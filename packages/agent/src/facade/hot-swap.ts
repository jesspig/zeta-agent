import { createPluginTransaction, type Disposer } from "@zeta-agent/framework";
import { reviewExtension } from "@zeta-agent/framework";
import type { AgentPlugin } from "@zeta-agent/agent-framework";
import type { AgentContext } from "./context";
import type { HotPluginGeneration, PluginInstallation } from "./types.plugin";
import type { HotGenerationState } from "./plugin-contributions";
import { asHotPlugin, createPluginInvocationGate, extensionSourceOf, isIsolatedPlugin } from "./plugin-review";

const serviceSlotsOf = (candidate: AgentPlugin, defaultRealm: symbol): readonly { readonly name: string; readonly realm: symbol }[] =>
  candidate.contributions.flatMap((item) =>
    item.kind === "service" ? [{ name: item.name, realm: item.realm ?? defaultRealm }] : []
  );

/** 热替换插件的独立安装事务：新世代先完整安装成功，才替换旧世代。 */
export function hotSwapPlugin(ctx: AgentContext, id: string, plugin: AgentPlugin): HotPluginGeneration {
  if (ctx.disposed) throw new Error("AGENT_DISPOSED");
  if (typeof id !== "string" || id.length === 0) throw new Error("HOT_PLUGIN_ID_REQUIRED");
  const candidate = asHotPlugin(plugin);
  const previous = ctx.hotGenerations.get(id);
  // 替换前保留旧 service 槽：事务中途失败时连带恢复，避免同名注册覆盖后留下空洞。
  const oldServiceSlots = previous === undefined ? [] : ctx.serviceRegistry.snapshot().filter((slot) =>
    previous.serviceSlots.some((owned) => owned.name === slot.name && owned.realm === slot.realm)
  );
  // T-14：热替换与初始安装走同一审查入口 reviewExtension；未批准只放行数据型 section。
  const review = reviewExtension(extensionSourceOf(candidate), ctx.pluginPolicy);
  const approved = review.decision === "allowed";
  const hotGeneration = ++ctx.pluginGeneration;
  const tx = createPluginTransaction<AgentPlugin>({ generation: () => hotGeneration });
  // T-13：隔离插件热替换同样注入 T-11/T-12 调用门禁（IPC gate 生效面）。
  if (isIsolatedPlugin(candidate)) {
    candidate.setInvocationGate(createPluginInvocationGate(ctx.egressPolicy, ctx.allowedDirectories));
  }
  tx.stage([{ item: candidate, meta: { name: candidate.name, trusted: approved } }]);
  const issues = tx.validate();
  if (issues.length > 0) throw new Error(`PLUGIN_VALIDATION_FAILED: ${issues.map((issue) => issue.reason).join(",")}`);
  const contributionStops: Disposer[] = [];
  const installations: PluginInstallation[] = [];
  const result = tx.commit({
    install: (entry) => {
      const dispose = entry.item.install();
      ctx.pluginTracking.set(entry.item, ctx.addDisposer(ctx.pluginManager.trackInstall(entry.item)));
      return dispose;
    },
    apply: (entry, record) => {
      const installation: PluginInstallation = {
        plugin: entry.item,
        generation: hotGeneration,
        dispose: record.dispose,
        realm: ctx.defaultRealm,
        review: {
          decision: review.decision,
          reason: `HOT_RELOAD:${review.reason}`,
          source: review.source,
        },
        status: "ACTIVE",
      };
      ctx.pluginInstallations.push(installation);
      installations.push(installation);
      const contributionDisposers: Disposer[] = [];
      ctx.installationContributionDisposers.set(installation, contributionDisposers);
      for (const item of entry.item.contributions) {
        // T-14：未经批准的热替换只允许数据型 section；hook/tool/service 一律不注册。
        if (!entry.trusted && item.kind !== "section") continue;
        const stop = ctx.contributionHost.apply(item, {
          realm: item.realm ?? ctx.defaultRealm,
          order: item.order ?? entry.order,
          priority: item.priority ?? entry.item.priority,
          dependsOn: item.dependsOn ?? entry.item.dependsOn,
          owner: entry.item.name,
          replaceable: item.replaceable ?? entry.replaceable,
          required: item.required ?? entry.required,
          source: item.source ?? entry.source,
          trusted: item.trusted ?? entry.trusted,
          generation: hotGeneration,
        });
        contributionDisposers.push(stop);
        contributionStops.push(stop);
      }
      installation.status = ctx.pluginManager.syncPluginStatus(entry.item).status;
    },
    unapply: (entry, record) => {
      const index = ctx.pluginInstallations.findIndex((item) => item.dispose === record.dispose);
      if (index >= 0) ctx.pluginInstallations.splice(index, 1);
      for (const installation of installations) ctx.installationContributionDisposers.delete(installation);
      const tracked = ctx.pluginTracking.get(entry.item);
      tracked?.();
      ctx.pluginTracking.delete(entry.item);
    },
  });
  if (result.error !== undefined) {
    // 事务回滚只调用 install() 原样 disposer；这里补足部分已注册的贡献，并恢复被覆盖的旧 service。
    for (const stop of [...contributionStops].reverse()) stop();
    for (const slot of oldServiceSlots) {
      ctx.serviceRegistry.register({
        name: slot.name,
        value: slot.value,
        realm: slot.realm,
        order: slot.order,
        replaceable: slot.replaceable,
        required: slot.required,
        source: slot.source,
      });
    }
    throw result.error;
  }
  if (previous !== undefined && previous.status === "ACTIVE") {
    previous.status = "RETIRING";
    ctx.retireIfIdle(previous);
  }
  const state: HotGenerationState = {
    id,
    generation: hotGeneration,
    plugin: candidate,
    superseded: previous?.plugin,
    status: "ACTIVE",
    inFlight: 0,
    disposeCount: 0,
    disposers: [...result.installed.map((record) => record.dispose), ...contributionStops].map(ctx.addDisposer),
    installations,
    toolNames: candidate.contributions.flatMap((item) => item.kind === "tool" ? [item.tool.name] : []),
    serviceSlots: serviceSlotsOf(candidate, ctx.defaultRealm),
    handle: undefined as unknown as HotPluginGeneration,
  };
  state.handle = {
    id,
    generation: hotGeneration,
    plugin: candidate,
    get superseded() { return state.superseded; },
    get status() { return state.status; },
    get inFlight() { return state.inFlight; },
    get disposeCount() { return state.disposeCount; },
    dispose: () => ctx.disposeGeneration(state),
  };
  ctx.hotGenerations.set(id, state);
  return state.handle;
}

export function revertHotPlugin(ctx: AgentContext, handle: HotPluginGeneration): void {
  const state = [...ctx.hotGenerations.values()].find((item) => item.handle === handle);
  if (state === undefined || state.status === "DISPOSED") return;
  const superseded = state.superseded;
  state.status = "RETIRING";
  ctx.retireIfIdle(state);
  if (superseded !== undefined && !ctx.disposed) hotSwapPlugin(ctx, handle.id, superseded);
}
