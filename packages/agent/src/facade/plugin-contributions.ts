import { AsyncLocalStorage } from "node:async_hooks";
import {
  AgentPluginManager,
  createInbox,
  createPluginRegistry,
  createContributionHost,
  DEFAULT_PLUGIN_REALM,
  type HookEntry,
  type HookSnapshot,
  type PluginContribution,
  type PluginRegistry,
  type ToolDescriptor,
} from "@zeta-agent/agent-framework";
import { createPluginTransaction, DEFAULT_EXTENSION_POLICY, reviewExtension, type Disposer } from "@zeta-agent/framework";
import type { AgentContext } from "./context";
import { registryView } from "./contribution-context";
import type { WrapRegistrationOptions, TaskRegistrationOptions, PluginInstallation, PluginReviewRecord } from "./types.plugin";
import { createEventBus, createPluginInvocationGate, extensionSourceOf, isIsolatedPlugin } from "./plugin-review";

interface RunLease {
  readonly generation: number;
  readonly controller: AbortController;
  promise: Promise<readonly import("@zeta-agent/agent-framework").AgentMessage[]>;
}

interface PluginToolEntry {
  readonly tool: import("@zeta-agent/agent-framework").PluginTool;
  readonly token: object;
  readonly meta: import("@zeta-agent/agent-framework").ContributionContext;
  readonly dispose: () => void;
}

interface AfterHookAccumulator {
  readonly event: import("@zeta-agent/agent-framework").AgentEvent;
  readonly overrides: Record<string, unknown>;
}

interface FrozenService {
  readonly name: string;
  readonly realm: symbol;
  readonly value: unknown;
}

export interface DispatchScope {
  readonly hooks: HookSnapshot;
  readonly tools: ReadonlyMap<string, ToolDescriptor>;
  readonly sections: readonly string[];
  readonly tasks: readonly { readonly name: string; readonly handler: (() => void | Promise<void>) | undefined }[];
  readonly services: readonly FrozenService[];
  readonly generations: readonly HotGenerationState[];
}

export interface HotGenerationState {
  readonly id: string;
  readonly generation: number;
  readonly plugin: import("@zeta-agent/agent-framework").AgentPlugin;
  readonly superseded: import("@zeta-agent/agent-framework").AgentPlugin | undefined;
  status: "ACTIVE" | "RETIRING" | "DISPOSED";
  inFlight: number;
  disposeCount: number;
  readonly disposers: Disposer[];
  readonly installations: PluginInstallation[];
  /** 本世代贡献的工具名：在途调用据此持有旧 descriptor。 */
  readonly toolNames: readonly string[];
  /** 本世代贡献的 service 槽位（name + realm）：在途调用据此解析旧值。 */
  readonly serviceSlots: readonly { readonly name: string; readonly realm: symbol }[];
  handle: import("./types.plugin").HotPluginGeneration;
}

type FacadeHookOptions = { readonly failClosed?: boolean; readonly reverse?: boolean };

/** 插件注册、调用快照与安装事务：HMR 只影响之后的新调用，在途 lease 归零后才撤销旧世代。 */
export function setupPluginInfrastructure(ctx: AgentContext): void {
  // 六类贡献注册表全部来自 per-agent framework Context 的 coeffect 提供方。
  const { registries, realm: defaultRealm } = ctx.contributionContext;
  const toolRegistry = registries.tool as unknown as PluginRegistry<PluginToolEntry>;
  const loadoutRegistry = registries.loadout as unknown as PluginRegistry<import("@zeta-agent/agent-framework").PluginTool>;
  ctx.pluginToolsRegistry = toolRegistry;
  ctx.declaredLoadoutRegistry = loadoutRegistry;
  ctx.pluginTools = registryView(toolRegistry, defaultRealm);
  ctx.declaredLoadout = registryView(loadoutRegistry, defaultRealm);
  // 插件生命周期（有序注册 / 幂等 disposer / LIFO 撤销）由 agent-framework 的核心管线提供。
  ctx.pluginManager = ctx.options.pluginManager ?? new AgentPluginManager();
  ctx.events = createEventBus();

  ctx.defaultRealm = defaultRealm;
  const sectionRegistry = registries.section;
  const wrapRegistry = registries.wrap as unknown as PluginRegistry<NonNullable<WrapRegistrationOptions["handler"]>>;
  const taskRegistry = registries.task as unknown as PluginRegistry<NonNullable<TaskRegistrationOptions["handler"]>>;
  const serviceRegistry = registries.service;
  const pluginInstallations: PluginInstallation[] = [];
  const pluginReviews: PluginReviewRecord[] = [];
  ctx.sectionRegistry = sectionRegistry;
  ctx.wrapRegistry = wrapRegistry;
  ctx.taskRegistry = taskRegistry;
  ctx.serviceRegistry = serviceRegistry;
  ctx.pluginInstallations = pluginInstallations;
  ctx.pluginReviews = pluginReviews;

  const dispatchScope = new AsyncLocalStorage<DispatchScope>();
  const hotGenerations = new Map<string, HotGenerationState>();
  ctx.dispatchScope = dispatchScope;
  ctx.hotGenerations = hotGenerations;
  const scopedHooks = (): HookSnapshot => dispatchScope.getStore()?.hooks ?? ctx.pluginManager.snapshot();
  ctx.scopedHooks = scopedHooks;
  ctx.hookRun = <I>(
    chain: string,
    input: I,
    signal?: AbortSignal,
    options?: FacadeHookOptions
  ): Promise<I> => ctx.pluginManager.run(chain, input, signal, {
    ...(options ?? {}),
    snapshot: scopedHooks(),
  });
  ctx.hookRunEach = <I>(
    chain: string,
    input: I,
    signal: AbortSignal | undefined,
    visit: (value: unknown, entry: HookEntry<I>) => void | Promise<void>
  ): Promise<void> => ctx.pluginManager.runEach(chain, input, signal, visit, { snapshot: scopedHooks() });

  const installationContributionDisposers = new Map<PluginInstallation, Disposer[]>();
  const pluginTracking = new Map<import("@zeta-agent/agent-framework").AgentPlugin, Disposer>();
  ctx.installationContributionDisposers = installationContributionDisposers;
  ctx.pluginTracking = pluginTracking;

  function disposeGeneration(state: HotGenerationState): void {
    if (state.status === "DISPOSED") return;
    state.status = "DISPOSED";
    state.disposeCount += 1;
    for (const stop of [...state.disposers].reverse()) stop();
    for (const installation of state.installations) {
      const index = pluginInstallations.indexOf(installation);
      if (index >= 0) pluginInstallations.splice(index, 1);
      installationContributionDisposers.delete(installation);
      const tracked = pluginTracking.get(installation.plugin);
      if (tracked !== undefined) {
        tracked();
        pluginTracking.delete(installation.plugin);
      }
    }
    if (hotGenerations.get(state.id) === state) hotGenerations.delete(state.id);
  }
  function retireIfIdle(state: HotGenerationState): void {
    if (state.status === "RETIRING" && state.inFlight === 0) disposeGeneration(state);
  }
  ctx.disposeGeneration = disposeGeneration;
  ctx.retireIfIdle = retireIfIdle;

  function captureScope(): DispatchScope {
    const generations = [...hotGenerations.values()].filter((state) => state.status === "ACTIVE");
    for (const state of generations) state.inFlight += 1;
    // 只冻结热插件工具：宿主在 run 中直接注册的工具仍按原语义即时可见。
    const tools = new Map<string, ToolDescriptor>();
    for (const state of generations) {
      for (const name of state.toolNames) {
        const entry = ctx.pluginTools.get(name);
        if (entry !== undefined) tools.set(name, ctx.descriptorFor(entry.tool));
      }
    }
    // service 与工具同源冻结：只冻结热插件贡献的槽位，宿主/非热服务仍按实时注册表解析。
    const services: FrozenService[] = [];
    for (const state of generations) {
      for (const slot of state.serviceSlots) {
        services.push({
          name: slot.name,
          realm: slot.realm,
          value: serviceRegistry.resolve(slot.name, slot.realm),
        });
      }
    }
    return {
      hooks: ctx.pluginManager.snapshot(),
      tools,
      sections: sectionRegistry.snapshot().map((slot) => slot.value.text),
      tasks: taskRegistry.snapshot().map((slot) => ({ name: slot.name, handler: slot.value })),
      services,
      generations,
    };
  }
  function releaseScope(scope: DispatchScope): void {
    for (const state of scope.generations) {
      state.inFlight = Math.max(0, state.inFlight - 1);
      retireIfIdle(state);
    }
  }
  /** 在当前 scope 中运行；无论正常/异常都按同一 lease 视图释放世代引用。 */
  async function withScope<T>(fn: () => Promise<T>): Promise<T> {
    const scope = captureScope();
    try {
      return await dispatchScope.run(scope, fn);
    } finally {
      releaseScope(scope);
    }
  }
  ctx.captureScope = captureScope;
  ctx.releaseScope = releaseScope;
  ctx.withScope = withScope;

  /** 持久 inbox：外部可在运行中 steer()/followUp()，由下一轮轮首统一 poll。 */
  ctx.inbox = createInbox();
  ctx.nextHookName = (chain: string): string => `${chain}#${++ctx.hookSequence}`;
  function registerHook<I>(
    chain: string,
    fn: (input: I, signal?: AbortSignal) => unknown | Promise<unknown>,
    hookOptions?: { readonly priority?: number; readonly before?: readonly string[] },
    name?: string
  ): Disposer {
    return ctx.pluginManager.addHook<I>(
      chain,
      fn,
      hookOptions?.priority,
      name ?? ctx.nextHookName(chain),
      // T-23：before 声明参与 HookChain 拓扑排序与环检测（成环条目 FAILED，其余插件继续加载）。
      hookOptions?.before === undefined ? undefined : { dependsOn: hookOptions.before }
    );
  }
  ctx.registerHook = registerHook;
  ctx.pollQueueSources = async (signal: AbortSignal, kinds: "all" | "steering" = "all"): Promise<void> => {
    await ctx.hookRun("steering", ctx.inbox, signal);
    // prepareNextTurn 只重轮询 steering：followUp 在这里重入会与 natural end 外层消费互相喂料而无限续跑。
    if (kinds === "all") await ctx.hookRun("followUp", ctx.inbox, signal);
  };
  ctx.addDisposer = (dispose: () => void): () => void => ctx.pluginManager.addDisposer(dispose);

  /** 同名工具替换：旧条目先撤销，新条目用身份 disposer 登记，旧 disposer 晚到不误删。 */
  function registerToolEntry(tool: import("@zeta-agent/agent-framework").PluginTool, meta: Partial<import("@zeta-agent/agent-framework").ContributionContext> = {}): Disposer {
    const name = tool.name;
    if (typeof name !== "string" || name.length === 0) throw new Error("api.registerTool: name required");
    const existing = toolRegistry.resolve(name, defaultRealm);
    if (existing !== undefined) {
      if (existing.meta.required || meta.required === true) throw new Error(`REQUIRED_ROOT_REPLACED: ${name}`);
      if (!existing.meta.replaceable) throw new Error(`REPLACE_REJECTED: ${name}`);
      existing.dispose();
    }
    const token = {};
    const entryMeta: import("@zeta-agent/agent-framework").ContributionContext = {
      realm: meta.realm ?? defaultRealm,
      order: meta.order ?? 100,
      generation: meta.generation ?? ctx.pluginGeneration,
      replaceable: meta.replaceable ?? true,
      required: meta.required ?? false,
      source: meta.source,
      ...(meta.digest === undefined ? {} : { digest: meta.digest }),
      ...(meta.capabilities === undefined ? {} : { capabilities: meta.capabilities }),
      trusted: meta.trusted ?? false,
    };
    const entry: PluginToolEntry = { tool, token, meta: entryMeta, dispose: () => {} };
    const dispose = toolRegistry.register({
      name,
      realm: entryMeta.realm,
      order: entryMeta.order,
      replaceable: entryMeta.replaceable,
      required: entryMeta.required,
      source: entryMeta.source,
      value: entry,
    });
    Object.assign(entry, { dispose });
    ctx.addDisposer(dispose);
    return dispose;
  }
  ctx.registerToolEntry = registerToolEntry;

  const contributionExecutors: import("@zeta-agent/agent-framework").ContributionExecutors = {
    tool: (item, meta) => registerToolEntry(item.tool, meta),
    hook: (item) =>
      ctx.stream.subscribe((event) => {
        if (event.type === item.event) item.handler(event);
      }),
    section: (item, meta) =>
      sectionRegistry.register({
        name: `section:${String(meta.realm.description ?? "realm")}:${++ctx.sectionSequence}`,
        value: { text: item.text },
        realm: meta.realm,
        order: meta.order,
        replaceable: meta.replaceable,
        required: meta.required,
        source: meta.source,
      }),
    wrap: (item, meta) => {
      // registry 仅承载公开快照；真实执行经 manager 的 wrap 链（含拓扑排序/环隔离）。
      const stopRegistry = wrapRegistry.register({
        name: item.name,
        value: item.handler ?? (() => undefined),
        realm: meta.realm,
        order: meta.order,
        replaceable: meta.replaceable,
        required: meta.required,
        source: meta.source,
      });
      const ownerPrefix = meta.owner === undefined ? "" : `${meta.owner}:`;
      const stopHook = ctx.pluginManager.addHook<import("@zeta-agent/agent-framework").AgentEvent>(
        "wrap",
        (event, signal) => item.handler?.(event, signal),
        meta.priority ?? meta.order,
        `${ownerPrefix}${item.name}`,
        { dependsOn: meta.dependsOn }
      );
      return () => {
        stopHook();
        stopRegistry();
      };
    },
    task: (item, meta) =>
      taskRegistry.register({
        name: item.name,
        value: item.handler ?? (() => undefined),
        realm: meta.realm,
        order: meta.order,
        replaceable: meta.replaceable,
        required: meta.required,
        source: meta.source,
      }),
    service: (item, meta) =>
      serviceRegistry.register({
        name: item.name,
        value: item.value,
        realm: meta.realm,
        order: meta.order,
        replaceable: meta.replaceable,
        required: meta.required,
        source: meta.source,
      }),
  };
  ctx.contributionExecutors = contributionExecutors;
  ctx.contributionHost = createContributionHost(contributionExecutors, {
    defaultRealm,
    generation: () => ctx.pluginGeneration,
  });

  // 装配清单中的 builtin 服务走同一注册入口；显式 require 且不可替换。
  if (ctx.includeBuiltins) {
    for (const name of ctx.serviceNames) {
      ctx.addDisposer(ctx.contributionHost.apply(
        { kind: "service", name, value: undefined },
        { realm: defaultRealm, order: 0, replaceable: false, required: true, source: "builtin", trusted: true }
      ));
    }
  }

  /** staging → validate → commit；失败即 discard，install() 原样 disposer 逐插件留档。 */
  const pluginPolicy = ctx.options.pluginPolicy ?? DEFAULT_EXTENSION_POLICY;
  ctx.pluginPolicy = pluginPolicy;
  const stage = createPluginTransaction<import("@zeta-agent/agent-framework").AgentPlugin>({ generation: () => ctx.pluginGeneration });
  const stagedInputs: any[] = [];
  for (const plugin of ctx.plugins) {
    // 宿主显式传入的插件对象按贡献内容生成 digest；标记外部来源的插件必须自带 digest。
    // T-14：source 构造与热替换共用 extensionSourceOf（同一审查入口）。
    const review = reviewExtension(extensionSourceOf(plugin), pluginPolicy);
    pluginReviews.push({ plugin, review });
    if (review.decision === "denied") continue;
    // T-13：隔离插件的可执行项只能经 IPC 调用；把 T-11/T-12 边界注入到调用门禁。
    if (isIsolatedPlugin(plugin)) {
      plugin.setInvocationGate(createPluginInvocationGate(ctx.egressPolicy, ctx.allowedDirectories));
    }
    stagedInputs.push({
      item: plugin,
      meta: {
        name: plugin.name,
        realm: plugin.realm ?? defaultRealm,
        order: plugin.order ?? 100,
        replaceable: plugin.replaceable ?? true,
        required: plugin.required ?? false,
        source: plugin.source,
        digest: plugin.digest,
        capabilities: plugin.capabilities,
        trusted: review.decision === "allowed",
      },
    });
  }
  stage.stage(stagedInputs);
  const validationIssues = stage.validate();
  if (validationIssues.length > 0) {
    throw new Error(`PLUGIN_VALIDATION_FAILED: ${validationIssues.map((issue) => issue.reason).join(",")}`);
  }
  const installResult = stage.commit({
    install: (entry) => {
      ctx.pluginGeneration += 1;
      // T-13 信任收口：宿主只对可信插件调用 install()；不可信插件的 install 永不进入宿主。
      const dispose = entry.trusted ? entry.item.install() : (): void => undefined;
      // 保留 install() 原样 disposer；管理器只登记状态/顺序，不重复调用 install。
      pluginTracking.set(entry.item, ctx.addDisposer(ctx.pluginManager.trackInstall(entry.item)));
      return dispose;
    },
    apply: (entry, record) => {
      const generation = ctx.pluginGeneration;
      const installation: PluginInstallation = {
        plugin: entry.item,
        generation,
        dispose: record.dispose,
        realm: entry.realm ?? defaultRealm,
        review: pluginReviews.find((item) => item.plugin === entry.item)?.review
          ?? { decision: "allowed", reason: "TRUSTED", source: { origin: "user", trusted: true } },
        status: "ACTIVE",
      };
      pluginInstallations.push(installation);
      const contributionDisposers: Disposer[] = [];
      installationContributionDisposers.set(installation, contributionDisposers);
      ctx.addDisposer(record.dispose);
      for (const item of entry.item.contributions) {
        // T-13 信任收口：宿主只对可信插件注册可执行项；不可信工具/服务/wrap/task 同理。
        if (!entry.trusted && item.kind !== "section") continue;
        const stop = ctx.contributionHost.apply(item, {
          realm: item.realm ?? entry.realm ?? defaultRealm,
          order: item.order ?? entry.order,
          priority: item.priority ?? entry.item.priority,
          dependsOn: item.dependsOn ?? entry.item.dependsOn,
          owner: entry.item.name,
          replaceable: item.replaceable ?? entry.replaceable,
          required: item.required ?? entry.required,
          source: item.source ?? entry.source,
          digest: item.digest ?? entry.digest,
          capabilities: item.capabilities ?? entry.capabilities,
          trusted: item.trusted ?? entry.trusted,
          generation,
        });
        const tracked = ctx.addDisposer(stop);
        contributionDisposers.push(tracked);
      }
      // 环只让目标插件 FAILED；其他插件的 hook 继续留在同一链上执行。
      installation.status = ctx.pluginManager.syncPluginStatus(entry.item).status;
    },
    unapply: (entry, record) => {
      const index = pluginInstallations.findIndex((item) => item.dispose === record.dispose);
      const installation = index >= 0 ? pluginInstallations[index] : undefined;
      if (installation === undefined) return;
      for (const stop of installationContributionDisposers.get(installation) ?? []) stop();
      installationContributionDisposers.delete(installation);
      pluginTracking.get(entry.item)?.();
      pluginTracking.delete(entry.item);
      pluginInstallations.splice(index, 1);
    },
  });
  if (installResult.error !== undefined) throw installResult.error;
  // 最后一批贡献也可能补全依赖图：统一重算所有插件状态，环只影响目标插件。
  for (const installation of pluginInstallations) {
    installation.status = ctx.pluginManager.syncPluginStatus(installation.plugin).status;
  }
}
