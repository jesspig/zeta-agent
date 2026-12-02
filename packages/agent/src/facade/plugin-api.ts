import { createCoreContext, type AgentEvent, type Inbox, type AgentMessage, type CoreContextLike } from "@zeta-agent/agent-framework";
import { projectCapabilities } from "../assembly/capability-probes";
import { GATE_DECISION } from "./plugin-review";
import type { AgentContext } from "./context";
import type { PluginApiSurface } from "./types.plugin";

/** 插件对外注册 API：所有贡献都经 pluginManager/contributionHost，disposer 统一进生命周期栈。 */
export function createPluginApi(ctx: AgentContext): PluginApiSurface {
  const api: PluginApiSurface = {
    registerTool(tool) {
      return ctx.registerToolEntry(tool);
    },
    onEvent(handler) {
      return ctx.addDisposer(ctx.stream.subscribe(handler));
    },
    addConverter(fn) {
      return ctx.registerHook<unknown>("converter", (input) => fn(input));
    },
    addContextTransform(fn) {
      return ctx.registerHook<unknown>("contextTransform", (input) => fn(input));
    },
    addBeforeToolCall(fn, options) {
      // T-23：BeforeHook 返回 GateDecision 时写入事件槽（before 管线统一裁决）；
      // {priority, before} 透传 HookChain（before 参与拓扑排序与环检测）。
      return ctx.registerHook<AgentEvent>(
        "beforeToolCall",
        (event, signal) => {
          const decision = fn(event, signal);
          if (decision !== undefined && decision !== null && typeof decision === "object") {
            (event as Record<symbol, unknown>)[GATE_DECISION] = decision;
          }
          return decision;
        },
        options
      );
    },
    addAfterToolCall(fn) {
      return ctx.registerHook<{ readonly event: AgentEvent; readonly overrides: Record<string, unknown> }>(
        "afterToolCall",
        async (input, signal) => {
          const override = await fn(input.event, signal);
          if (typeof override === "object" && override !== null) Object.assign(input.overrides, override);
        }
      );
    },
    addTurnBoundary(fn) {
      return ctx.registerHook<AgentEvent>("turnBoundary", (event, signal) => fn(event, signal));
    },
    addPrepareRequest(fn) {
      return ctx.registerHook<unknown>("prepareRequest", (input, signal) => fn(input, signal));
    },
    addPrepareNextTurn(fn) {
      return ctx.registerHook<unknown>("prepareNextTurn", (input, signal) => fn(input, signal));
    },
    provideSteering(source) {
      return ctx.registerHook<Inbox>("steering", async (inbox) => {
        const message = await source.next() as AgentMessage | undefined;
        if (message !== undefined) inbox.steer(message);
      }, undefined, `steering:${source.name ?? ctx.nextHookName("steering")}`);
    },
    provideFollowUp(source) {
      return ctx.registerHook<Inbox>("followUp", async (inbox) => {
        const message = await source.next() as AgentMessage | undefined;
        if (message !== undefined) inbox.followUp(message);
      }, undefined, `followUp:${source.name ?? ctx.nextHookName("followUp")}`);
    },
    provideStreamFn(fn) {
      return ctx.registerHook<unknown>("streamFn", (input) => fn(input));
    },
    declareToolLoadout(tools) {
      const registry = ctx.declaredLoadoutRegistry;
      const names = new Set(tools.map((tool) => tool.name));
      for (const slot of registry.snapshot(ctx.defaultRealm)) {
        if (!names.has(slot.name)) slot.value.dispose();
      }
      for (const tool of tools) {
        const existing = registry.resolve(tool.name, ctx.defaultRealm);
        if (existing !== undefined) existing.value.dispose();
        const entry = { tool, dispose: () => {} };
        const dispose = registry.register({ name: tool.name, realm: ctx.defaultRealm, replaceable: true, value: entry });
        Object.assign(entry, { dispose });
      }
    },
    // T-25：Context（framework）缺 core 新增的 use/set/onDispose——经 createCoreContext 适配补齐（base 代理）。
    useContext: () => {
      // 适配器内部只消费 base.get/base.effect（契约面）；cast 限于此用途。
      const base = (ctx.options.coreContext ?? ctx.observedContext) as CoreContextLike | undefined;
      return base === undefined ? undefined : createCoreContext(base);
    },
    events: ctx.events,
    // 统一消费 ctx.capabilityReports；partial/pending 投影为 degraded，绝不放大成 enabled。
    capabilities: () => projectCapabilities(ctx.capabilityReports, ctx.securityBackend.capabilities()),
    onEffect: (handler) => ctx.effectBridge.onEffect(handler),
    addRedactor: (rule) => ctx.logger.addRedactor(rule),
    trackDisposer(dispose) {
      return ctx.addDisposer(dispose);
    },
    declareEmissionTools(names) {
      const added = [...new Set(names)];
      for (const name of added) ctx.pluginEmissionRefs.set(name, (ctx.pluginEmissionRefs.get(name) ?? 0) + 1);
      ctx.recomputeEmissionTools();
      let armed = true;
      return ctx.addDisposer(() => {
        if (!armed) return;
        armed = false;
        for (const name of added) {
          const count = ctx.pluginEmissionRefs.get(name) ?? 0;
          if (count <= 1) ctx.pluginEmissionRefs.delete(name);
          else ctx.pluginEmissionRefs.set(name, count - 1);
        }
        ctx.recomputeEmissionTools();
      });
    },
    addSection(text, options = {}) {
      return ctx.addDisposer(ctx.contributionHost.apply(
        { kind: "section", text },
        { ...options, realm: options.realm ?? ctx.defaultRealm }
      ));
    },
    addWrap(name, options = {}) {
      const { handler, ...meta } = options;
      return ctx.addDisposer(ctx.contributionHost.apply(
        { kind: "wrap", name, ...(handler === undefined ? {} : { handler }) },
        { ...meta, realm: meta.realm ?? ctx.defaultRealm }
      ));
    },
    addTask(name, options = {}) {
      const { handler, ...meta } = options;
      return ctx.addDisposer(ctx.contributionHost.apply(
        { kind: "task", name, ...(handler === undefined ? {} : { handler }) },
        { ...meta, realm: meta.realm ?? ctx.defaultRealm }
      ));
    },
    addService(name, value, options = {}) {
      return ctx.addDisposer(ctx.contributionHost.apply(
        { kind: "service", name, value },
        { ...options, realm: options.realm ?? ctx.defaultRealm }
      ));
    },
    disposeAll() {
      ctx.pluginManager.disposeAll();
      ctx.pluginInstallations.length = 0;
      ctx.installationContributionDisposers.clear();
      ctx.pluginTracking.clear();
    },
  };
  ctx.api = api;
  // 兼容门面贡献的 hook 同样纳入 api 生命周期，由 disposeAll 撤销。
  for (const item of ctx.contributions) {
    if (item.kind !== "hook") continue;
    const handler: (event: AgentEvent) => void = item.handler;
    ctx.addDisposer(ctx.stream.subscribe((event) => {
      if (event.type === item.event) handler(event);
    }));
  }
  return api;
}
