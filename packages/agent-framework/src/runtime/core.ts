import type { Disposer } from "@zeta-agent/framework";
import type {
  AgentPluginApi,
  AgentTool,
  Capabilities,
  CoreContextLike,
  EffectMeta,
  EventBus,
  RedactRule,
  StreamFn,
} from "../types";
import { AgentPluginManager, type PluginPipelineConfig } from "../plugins/manager";
import { createContributionHost, type ContributionHost } from "../plugins/contribution-host";
import { DEFAULT_PLUGIN_REALM } from "../plugins/registry";
import type { AgentPlugin } from "../plugins/types";
import type { CoeffectKey, Effect } from "@zeta-agent/framework";
import {
  createEventStream,
  type AgentEvent,
  type AgentListener,
  type AgentMessage,
  type AgentState,
  type EventStream,
  type UsageSnapshot,
} from "./agent";
import { createInbox, type Inbox, type InboxMessage, type QueueMode, type QueueTarget } from "./inbox";
import {
  asNextTurnUpdate,
  runLoop,
  type AssistantResult,
  type LastTurn,
  type LoopDecision,
  type LoopRuntime,
  type NextTurnUpdate,
  type SourcePollPhase,
  type ToolCall,
} from "./loop";
import { createToolPipeline, createToolRegistry } from "../tools/pipeline";

const UNSUPPORTED_CAPABILITIES: Capabilities = Object.freeze({
  isolation: "unsupported",
  seccomp: "unsupported",
  fsConfinement: "unsupported",
  auditSink: "unsupported",
  egressDefaultDeny: "unsupported",
});

/**
 * core context 适配器（T-24 步骤 2）：注入的 base（旧形状 {get, effect}）优先代理，
 * use/set/onDispose 为 core 提供的实现——set 写本地值（get 在 base 未命中时回落），
 * use/onDispose 的逆操作按 LIFO 撤销（dispose 逆序执行）。
 */
export function createCoreContext(
  base?:
    | CoreContextLike
    | { get<T>(key: CoeffectKey<T>): T; effect(callback: (ctx: CoreContextLike) => Effect, label?: string): Disposer }
    | undefined
): CoreContextLike & { dispose: () => void } {
  const values = new Map<symbol, unknown>();
  const reversals: (() => void)[] = [];
  return {
    get(key) {
      if (base !== undefined) {
        try {
          return base.get(key);
        } catch (error) {
          if (values.has(key.symbol)) return values.get(key.symbol) as never;
          throw error;
        }
      }
      if (values.has(key.symbol)) return values.get(key.symbol) as never;
      throw new Error(`CORE_CONTEXT_KEY_MISSING: ${String(key.namespace)}/${String(key.name)}`);
    },
    effect(callback, label) {
      if (base !== undefined) return base.effect(callback, label);
      // 无 base 时没有 framework Effect 运行时：同步执行回调并返回空逆（如实不假装有 fiber 语义）。
      callback(undefined as never);
      return () => {};
    },
    use(component) {
      const reversal = component.apply();
      const wrapped = () => {
        if (typeof reversal === "function") reversal();
      };
      reversals.push(wrapped);
      let armed = true;
      // 全仓 Disposer 惯例：调用即撤销（先移出 LIFO 栈，再执行逆操作；dispose() 只撤销剩余项）。
      return () => {
        if (!armed) return;
        armed = false;
        const index = reversals.indexOf(wrapped);
        if (index >= 0) reversals.splice(index, 1);
        wrapped();
      };
    },
    set(key, value) {
      values.set(key.symbol, value);
    },
    onDispose(fn) {
      const wrapped = () => fn();
      reversals.push(wrapped);
      let armed = true;
      return () => {
        if (!armed) return;
        armed = false;
        const index = reversals.indexOf(wrapped);
        if (index >= 0) reversals.splice(index, 1);
        wrapped();
      };
    },
    dispose() {
      for (const reversal of [...reversals].reverse()) reversal();
      reversals.length = 0;
    },
  };
}

/**
 * 批量/单条入参归一（T-21 步骤 3）：非法参数显式抛错（调用方 reject/上抛），
 * 避免运行时把非法输入静默当成 0 条或 1 条处理。
 */
function normalizeInboxMessages(input: AgentMessage | readonly AgentMessage[], api: string): readonly AgentMessage[] {
  if (Array.isArray(input)) {
    for (const message of input) {
      if (message === null || typeof message !== "object" || typeof (message as AgentMessage).role !== "string") {
        throw new Error(`${api}: expected AgentMessage[] entries`);
      }
    }
    return input;
  }
  if (input === null || typeof input !== "object" || typeof (input as AgentMessage).role !== "string") {
    throw new Error(`${api}: expected AgentMessage or AgentMessage[]`);
  }
  return [input as AgentMessage];
}

function createSharedEventBus(): EventBus {
  const listeners = new Map<string, Set<(event: AgentEvent) => void>>();
  return {
    on(name, listener) {
      let bucket = listeners.get(name);
      if (bucket === undefined) {
        bucket = new Set();
        listeners.set(name, bucket);
      }
      bucket.add(listener);
      return () => { bucket?.delete(listener); };
    },
    emit(name, event) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(event);
    },
  };
}

export interface CoreLoopHooks {
  readonly prepareNextTurn?: (context: unknown, signal?: AbortSignal) => unknown | Promise<unknown>;
  readonly prepareRequest?: (request: unknown, signal?: AbortSignal) => unknown | Promise<unknown>;
  readonly finishTurn?: LoopRuntime["finishTurn"];
  readonly pollFollowUp?: LoopRuntime["pollFollowUp"];
}

/** 通用核心工厂参数：工具与 provider 一律注入，核心不内置任何实现。 */
export interface CoreAgentOptions {
  readonly streamFn?: StreamFn;
  readonly plugins?: readonly AgentPlugin[];
  readonly tools?: readonly AgentTool[];
  readonly systemPrompt?: string | (() => string);
  readonly coreContext?: CoreContextLike;
  readonly eventBus?: EventBus;
  readonly capabilities?: () => Capabilities;
  readonly onEffect?: (handler: (meta: EffectMeta) => void) => Disposer;
  readonly emitEffect?: (meta: EffectMeta) => void;
  readonly addRedactor?: (rule: RedactRule) => Disposer;
  readonly pipeline?: Partial<PluginPipelineConfig>;
  readonly pluginManager?: AgentPluginManager;
  readonly loopHooks?: CoreLoopHooks;
  /** 单次 run 的 provider 回合上限。 */
  readonly turnBudget?: number;
}

export interface CorePluginApi extends AgentPluginApi {
  disposeAll(): void;
}

const CONTINUE_DECISION: LoopDecision = Object.freeze({ action: "continue" });
const END_DECISION: LoopDecision = Object.freeze({ action: "end" });

type CoreTool = {
  readonly name: string;
  readonly execute: (input: never, signal?: AbortSignal) => unknown;
  readonly executionMode?: "sequential" | "parallel";
};

interface RunLease {
  readonly generation: number;
  readonly controller: AbortController;
  promise: Promise<readonly AgentMessage[]>;
}

/** 通用 Agent 核心：插件管线 + loop + 事件流 + 生命周期。 */
export class Agent {
  private readonly stream: EventStream = createEventStream();
  private readonly manager: AgentPluginManager;
  private readonly baseStreamFn: StreamFn | undefined;
  private readonly tools = new Map<string, CoreTool>();
  private readonly coreContextValue: CoreContextLike | undefined;
  private readonly bus: EventBus;
  private readonly capabilitiesFn: () => Capabilities;
  private readonly onEffectFn: (handler: (meta: EffectMeta) => void) => Disposer;
  private readonly emitEffectFn: ((meta: EffectMeta) => void) | undefined;
  private readonly addRedactorFn: (rule: RedactRule) => Disposer;
  private readonly systemPrompt: string | (() => string) | undefined;
  private readonly loopHooks: CoreLoopHooks;
  private readonly turnBudget: number | undefined;
  private readonly inbox: Inbox = createInbox();
  // T-24：六类贡献中 section/wrap/task/service 的 core 级注册表（tool 走 tools，hook 走事件流）。
  private readonly sections: { readonly text: string; readonly order: number; readonly realm: symbol }[] = [];
  private readonly wraps: {
    readonly name: string;
    readonly handler: ((event: AgentEvent, signal?: AbortSignal) => void | Promise<void>) | undefined;
    readonly order: number;
    readonly realm: symbol;
  }[] = [];
  private readonly tasks = new Map<string, (() => void | Promise<void>) | undefined>();
  private readonly services = new Map<string, unknown>();
  private readonly contributionHost: ContributionHost;
  private activeSignal: AbortSignal | undefined;

  private abortedValue = false;
  private generation = 0;
  private activeRun: RunLease | undefined;
  private lastTurnHadNativeTools = false;

  readonly api: CorePluginApi;
  readonly plugins: AgentPluginManager;

  constructor(options: CoreAgentOptions = {}) {
    this.manager = options.pluginManager ?? new AgentPluginManager({ config: options.pipeline });
    this.plugins = this.manager;
    this.baseStreamFn = options.streamFn;
    // T-24：core context 总是经 core 适配器（use/set/onDispose 为 core 提供的实现）；
    // 注入的 base（旧形状 {get, effect}）优先代理，缺失能力由适配器补齐。
    const coreContext = createCoreContext(options.coreContext);
    this.coreContextValue = coreContext;
    this.manager.addDisposer(coreContext.dispose);
    this.bus = options.eventBus ?? createSharedEventBus();
    this.capabilitiesFn = options.capabilities ?? (() => UNSUPPORTED_CAPABILITIES);
    this.onEffectFn = options.onEffect ?? (() => () => {});
    this.emitEffectFn = options.emitEffect;
    this.addRedactorFn = options.addRedactor ?? (() => () => {});
    this.systemPrompt = options.systemPrompt;
    this.loopHooks = options.loopHooks ?? {};
    this.turnBudget = options.turnBudget;
    // T-24：六类贡献经 createContributionHost 装配（apply 精确 disposer、disposeAll LIFO）。
    this.contributionHost = createContributionHost(
      {
        tool: (item) => {
          const name = item.tool.name;
          this.tools.set(name, item.tool as CoreTool);
          return () => {
            // 仅回滚仍是本引用的条目（不误删后续同名替换者）。
            if (this.tools.get(name) === item.tool) this.tools.delete(name);
          };
        },
        hook: (item) => {
          const event = item.event;
          const handler = item.handler;
          const stop = this.stream.subscribe(async (flow) => {
            if (flow.type === event) await handler(flow);
          });
          return this.manager.addDisposer(stop);
        },
        section: (item, ctx) => {
          const entry = { text: item.text, order: ctx.order, realm: ctx.realm };
          this.sections.push(entry);
          return () => {
            const index = this.sections.indexOf(entry);
            if (index >= 0) this.sections.splice(index, 1);
          };
        },
        wrap: (item, ctx) => {
          const entry = {
            name: item.name,
            handler: item.handler,
            order: ctx.order,
            realm: ctx.realm,
          };
          this.wraps.push(entry);
          return () => {
            const index = this.wraps.indexOf(entry);
            if (index >= 0) this.wraps.splice(index, 1);
          };
        },
        task: (item) => {
          this.tasks.set(item.name, item.handler);
          return () => {
            if (this.tasks.get(item.name) === item.handler) this.tasks.delete(item.name);
          };
        },
        service: (item) => {
          this.services.set(item.name, item.value);
          return () => {
            if (this.services.get(item.name) === item.value) this.services.delete(item.name);
          };
        },
      },
      { generation: () => this.generation }
    );

    // legacy 字段 hook 经 setLegacy 进入同一链（最低优先级），生产路径不再旁路调用。
    const legacyHooks = this.loopHooks;
    if (legacyHooks.prepareRequest !== undefined) {
      this.manager.setLegacy("prepareRequest", (input) =>
        legacyHooks.prepareRequest!(input, this.activeSignal) ?? input);
    }
    if (legacyHooks.prepareNextTurn !== undefined) {
      this.manager.setLegacy("prepareNextTurn", (input) =>
        legacyHooks.prepareNextTurn!(input, this.activeSignal));
    }
    if (legacyHooks.finishTurn !== undefined) {
      this.manager.setLegacy("turnBoundary", (input) => {
        const event = input as AgentEvent;
        const turn: LastTurn = event.type === "turn_end"
          ? { message: event.message, toolResults: event.toolResults }
          : { message: { role: "assistant", content: "" }, toolResults: [] };
        return legacyHooks.finishTurn!(turn, this.activeSignal);
      });
    }
    if (legacyHooks.pollFollowUp !== undefined) {
      this.manager.setLegacy("pollFollowUp", async () =>
        (await legacyHooks.pollFollowUp!(this.activeSignal)) ?? undefined);
    }

    for (const tool of options.tools ?? []) this.tools.set(tool.name, tool);

    this.api = {
      registerTool: (tool) => {
        const name = tool.name;
        if (typeof name !== "string" || name.length === 0) throw new Error("api.registerTool: name required");
        const stop = this.manager.addDisposer(() => { this.tools.delete(name); });
        this.tools.set(name, tool);
        return stop;
      },
      onEvent: (handler) => this.manager.addDisposer(this.stream.subscribe(handler)),
      addConverter: (fn) => this.manager.addHook<unknown>("converter", fn),
      addContextTransform: (fn) => this.manager.addHook<unknown>("contextTransform", fn),
      addBeforeToolCall: (fn) => this.manager.addHook<AgentEvent>("beforeToolCall", fn),
      addAfterToolCall: (fn) => this.manager.addHook<AgentEvent>("afterToolCall", fn),
      addTurnBoundary: (fn) => this.manager.addHook<AgentEvent>("turnBoundary", fn),
      addPrepareRequest: (fn) => this.manager.addHook<unknown>("prepareRequest", fn),
      addPrepareNextTurn: (fn) => this.manager.addHook<unknown>("prepareNextTurn", fn),
      provideSteering: (source) => this.manager.addHook<Inbox>("steering", async (inbox) => {
        inbox.steer(await source.next() as AgentMessage);
      }),
      provideFollowUp: (source) => this.manager.addHook<Inbox>("followUp", async (inbox) => {
        inbox.followUp(await source.next() as AgentMessage);
      }),
      provideStreamFn: (fn) => this.manager.addHook<unknown>("streamFn", fn),
      declareToolLoadout: (tools) => {
        this.tools.clear();
        for (const tool of tools) this.tools.set(tool.name, tool);
      },
      useContext: () => this.coreContextValue,
      events: this.bus,
      capabilities: () => this.capabilitiesFn(),
      onEffect: (handler) => this.onEffectFn(handler),
      addRedactor: (rule) => this.addRedactorFn(rule),
      disposeAll: () => this.manager.disposeAll(),
    };

    for (const plugin of options.plugins ?? []) {
      // T-24：六类贡献全量走 contributionHost（apply 精确 disposer；旧插件只声明
      // tool/hook 时行为与迁移前一致——tool 进 tools、hook 订阅事件流）。
      for (const contribution of plugin.contributions) {
        this.contributionHost.apply(contribution, {
          realm: contribution.realm ?? DEFAULT_PLUGIN_REALM,
          order: contribution.order ?? plugin.order ?? 100,
          owner: plugin.name,
          ...(contribution.priority === undefined ? {} : { priority: contribution.priority }),
          ...(contribution.dependsOn === undefined ? {} : { dependsOn: contribution.dependsOn }),
          replaceable: contribution.replaceable ?? true,
          required: contribution.required ?? false,
        });
      }
    }
  }

  get aborted(): boolean {
    return this.abortedValue;
  }

  get state(): AgentState {
    return this.stream.getState();
  }

  get toolNames(): readonly string[] {
    return [...this.tools.keys()];
  }

  /** T-24：六类贡献注册表的只读视图（消费者按层取用；语义解释权在宿主层）。 */
  get pluginSections(): readonly { readonly text: string; readonly order: number; readonly realm: symbol }[] {
    return [...this.sections];
  }

  get pluginWraps(): readonly {
    readonly name: string;
    readonly handler: ((event: AgentEvent, signal?: AbortSignal) => void | Promise<void>) | undefined;
    readonly order: number;
    readonly realm: symbol;
  }[] {
    return [...this.wraps];
  }

  get pluginTasks(): readonly { readonly name: string; readonly handler: (() => void | Promise<void>) | undefined }[] {
    return [...this.tasks.entries()].map(([name, handler]) => ({ name, handler }));
  }

  get pluginServices(): ReadonlyMap<string, unknown> {
    return new Map(this.services);
  }

  /** 贡献宿主视图：disposeAll 为 LIFO；单项 disposer 幂等（T-24 AC-24 撤销面）。 */
  get contributions(): ContributionHost {
    return this.contributionHost;
  }

  subscribe(listener: AgentListener): Disposer {
    return this.stream.subscribe(listener);
  }

  abort(): void {
    this.abortedValue = true;
    this.activeRun?.controller.abort();
  }

  reset(): void {
    if (this.activeRun !== undefined) throw new Error("ACTIVE_RUN: reset 必须等待当前 run 结束");
    this.generation += 1;
    this.abortedValue = false;
    this.lastTurnHadNativeTools = false;
    this.inbox.clear("nextTurn");
    this.inbox.clear("nextStep");
    this.inbox.clear("followUp");
    this.stream.reset();
  }

  /**
   * 批量/单条 steer（T-21 / IF-12）：数组按顺序逐条入队（nextTurn push 保序），
   * inbox 顺序语义与单条完全一致；非法参数显式抛错，不做运行时静默猜测。
   */
  steer(messages: AgentMessage | readonly AgentMessage[]): void {
    for (const message of normalizeInboxMessages(messages, "steer")) {
      this.inbox.steer(message);
    }
  }

  /** 批量/单条 followUp：同 steer 的保序与校验语义（followUp 队列 push 保序）。 */
  followUp(messages: AgentMessage | readonly AgentMessage[]): void {
    for (const message of normalizeInboxMessages(messages, "followUp")) {
      this.inbox.followUp(message);
    }
  }

  inject(message: AgentMessage): InboxMessage {
    return this.inbox.inject(message);
  }

  setQueueMode(mode: QueueMode): void {
    this.inbox.setMode(mode);
  }

  getQueueMode(): QueueMode {
    return this.inbox.getMode();
  }

  queueSize(target: QueueTarget): number {
    return this.inbox.size(target);
  }

  private async pollQueueSources(signal: AbortSignal, kinds: "all" | "steering" = "all"): Promise<void> {
    await this.manager.run("steering", this.inbox, signal);
    // prepareNextTurn 只重轮询 steering：followUp 在这里重入会与 natural end 外层消费互相喂料而无限续跑。
    if (kinds === "all") await this.manager.run("followUp", this.inbox, signal);
  }

  async waitForIdle(): Promise<void> {
    while (this.activeRun !== undefined) {
      await this.activeRun.promise.catch(() => {});
    }
    await this.stream.waitForIdle();
  }

  emitEffect(meta: EffectMeta): void {
    this.emitEffectFn?.(meta);
  }

  /**
   * 批量/单条 prompt（T-21 / IF-12，runtime.md §3.4）：字符串走既有单条路径；
   * 数组按顺序逐条 steer 入队后开一次 run 消费（顺序与 terminate 语义不变）。
   * 非法参数（非字符串非数组、数组含非法项、空数组）显式 reject。
   */
  prompt(input: string | readonly AgentMessage[], signal?: AbortSignal): Promise<readonly AgentMessage[]> {
    if (typeof input === "string") {
      try {
        return this.startRun(input, signal);
      } catch (error) {
        return Promise.reject(error);
      }
    }
    try {
      const messages = normalizeInboxMessages(input, "prompt");
      if (messages.length === 0) throw new Error("prompt: messages array must not be empty");
      for (const message of messages) {
        this.inbox.steer(message);
      }
      return this.startRun(undefined, signal);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  continue(signal?: AbortSignal): Promise<readonly AgentMessage[]> {
    try {
      return this.startRun(undefined, signal);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private startRun(userText: string | undefined, externalSignal?: AbortSignal): Promise<readonly AgentMessage[]> {
    if (this.activeRun !== undefined) throw new Error("ACTIVE_RUN: 同一 Agent 同时只能运行一个 prompt/continue");
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted === true) onAbort();
    else externalSignal?.addEventListener("abort", onAbort, { once: true });
    const lease: RunLease = { generation: ++this.generation, controller, promise: Promise.resolve([]) };
    this.activeRun = lease;
    this.abortedValue = false;
    this.lastTurnHadNativeTools = false;
    const execution = this.executeRun(lease, userText).finally(() => {
      externalSignal?.removeEventListener("abort", onAbort);
      if (this.activeRun === lease) this.activeRun = undefined;
    });
    lease.promise = execution;
    return execution;
  }

  private resolveSystemPrompt(): string {
    if (typeof this.systemPrompt === "function") return this.systemPrompt();
    if (typeof this.systemPrompt === "string") return this.systemPrompt;
    return "";
  }

  private activeStreamFn(): StreamFn | undefined {
    const providers = this.manager.chain<StreamFn>("streamFn").snapshot();
    const provider = providers.at(-1)?.fn as StreamFn | undefined;
    return provider ?? this.baseStreamFn;
  }

  private async emitConverted(input: unknown, signal: AbortSignal): Promise<void> {
    const converters = this.manager.chain("converter").snapshot();
    for (const entry of converters) {
      const event = await entry.fn(input, signal) as AgentEvent | undefined;
      if (event !== undefined) await this.stream.emit(event, signal);
    }
  }

  private async executeRun(lease: RunLease, userText?: string): Promise<readonly AgentMessage[]> {
    const signal = lease.controller.signal;
    this.activeSignal = signal;
    // 空守卫：transcript 与 inbox 都为空才短路（T-21 批量 prompt 经 inbox 入队，
    // 新会话 transcript 为空但 inbox 非空时必须开跑）。
    if (
      userText === undefined &&
      this.stream.getState().messages.length === 0 &&
      this.inbox.size("nextTurn") === 0 &&
      this.inbox.size("followUp") === 0
    ) {
      return this.stream.getState().messages;
    }
    await this.stream.emit({ type: "agent_start" }, signal);

    const inbox = this.inbox;
    if (userText !== undefined) inbox.steer({ role: "user", content: userText });
    await this.pollQueueSources(signal);
    // followUp 交给 runLoop 外层：natural end 同轮消费，硬终局保留到下一个 run 的自然终局。

    const registry = createToolRegistry();
    for (const [name, tool] of this.tools) {
      registry.registerTool({
        name,
        // 核心工具不声明参数 schema：允许任意键，类型与业务校验由工具自身负责。
        inputSchema: { type: "object", properties: {}, additionalProperties: true },
        executionMode: tool.executionMode,
        execute: (input, exec) =>
          (tool.execute as (value: unknown, signal?: AbortSignal) => unknown)(input, exec.signal),
      });
    }

    const runtime: LoopRuntime = {
      inbox,
      signal,
      turnBudget: this.turnBudget,
      emit: (event) => this.stream.emit(event, signal),
      getState: () => this.stream.getState(),
      prepareNextTurn: async (): Promise<NextTurnUpdate | undefined> =>
        asNextTurnUpdate(await this.manager.run("prepareNextTurn", this.stream.getState(), signal)),
      pollSources: async (phase: SourcePollPhase): Promise<void> => {
        await this.pollQueueSources(signal, phase === "prepareNextTurn" ? "steering" : "all");
      },
      prepareRequest: async (request) => {
        const base = (request ?? {}) as { readonly messages?: readonly AgentMessage[] };
        const prompt = this.resolveSystemPrompt();
        const alreadyInjected = base.messages?.some((message) => message.role === "system" && message.content === prompt) === true;
        const seeded = {
          ...(request as object),
          messages: prompt.length > 0 && !alreadyInjected
            ? [{ role: "system" as const, content: prompt }, ...(base.messages ?? [])]
            : (base.messages ?? []),
        };
        return await this.manager.run("prepareRequest", seeded, signal);
      },
      finishTurn: async (turn: LastTurn): Promise<LoopDecision | undefined> => {
        const event: AgentEvent = { type: "turn_end", message: turn.message, toolResults: turn.toolResults };
        const outcome = await this.manager.run("turnBoundary", event, signal);
        if (isLoopDecision(outcome)) return outcome;
        // 原生工具结果必须被下一轮消费：显式 continue；否则 natural end 交给 runLoop 外层。
        if (this.lastTurnHadNativeTools && turn.toolResults.length > 0) return CONTINUE_DECISION;
        // 非原生 toolCalls（兼容文本标记等）保持单轮收束，避免默认续跑反复解析。
        if (turn.toolResults.length > 0) return END_DECISION;
        return undefined;
      },
      pollFollowUp: async () => {
        const followUps = inbox.poll("followUp").map((item) => item.body);
        return await this.manager.run("pollFollowUp", followUps, signal);
      },
      streamAssistant: async (request): Promise<AssistantResult> => this.streamAssistant(request, signal),
      toolPipeline: createToolPipeline({
        registry,
        manager: this.manager,
        signal: lease.controller.signal,
      }),
    };

    try {
      await runLoop(runtime);
    } catch (error) {
      if (!signal.aborted) {
        const message: AgentMessage = { role: "assistant", content: `Error: ${error instanceof Error ? error.message : String(error)}` };
        await this.stream.emit({ type: "message_start", message }, signal);
        await this.stream.emit({ type: "message_end", message }, signal);
        await this.stream.emit({ type: "turn_end", message, toolResults: [] }, signal);
        await this.stream.emit({ type: "agent_end", messages: [message] }, signal);
      }
    }
    return this.stream.getState().messages;
  }

  private async streamAssistant(request: unknown, signal: AbortSignal): Promise<AssistantResult> {
    const fn = this.activeStreamFn();
    let content = "";
    const calls: ToolCall[] = [];
    let stopReason: AssistantResult["stopReason"] = "stop";
    let terminal: { usage?: UsageSnapshot; durationMs?: number; responseId?: string } = {};
    let failure: unknown;
    this.lastTurnHadNativeTools = false;
    try {
      if (fn !== undefined) {
        const base = (request ?? {}) as { readonly messages?: readonly AgentMessage[] };
        for await (const chunk of fn({ ...base, messages: base.messages ?? [], signal })) {
          if (signal.aborted) { stopReason = "aborted"; break; }
          if (typeof chunk === "string") {
            await this.emitConverted(chunk, signal);
            content += chunk;
          } else if (typeof chunk === "object" && chunk !== null) {
            const record = chunk as { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown; id?: unknown; stopReason?: unknown; usage?: unknown; durationMs?: unknown; responseId?: unknown; error?: unknown };
            if (record.type === "text" && typeof record.text === "string") content += record.text;
            else if (record.type === "reasoning" && typeof record.text === "string") await this.emitConverted(record.text, signal);
            else if (record.type === "tool_call" && typeof record.name === "string") {
              calls.push({ id: typeof record.id === "string" ? record.id : `call-${calls.length + 1}`, name: record.name, args: parseArgs(record.arguments) });
            } else if (record.type === "done") {
              stopReason = isStopReason(record.stopReason) ? record.stopReason : "stop";
              terminal = {
                ...(typeof record.usage === "object" && record.usage !== null ? { usage: record.usage as UsageSnapshot } : {}),
                ...(typeof record.durationMs === "number" ? { durationMs: record.durationMs } : {}),
                ...(typeof record.responseId === "string" ? { responseId: record.responseId } : {}),
              };
              break;
            } else if (record.type === "error") {
              stopReason = "error";
              failure = record.error;
              // 错误终态只保留可诊断元数据；usage 不进入消息，避免重试后重复计费。
              terminal = {
                ...(typeof record.durationMs === "number" ? { durationMs: record.durationMs } : {}),
                ...(typeof record.responseId === "string" ? { responseId: record.responseId } : {}),
              };
              break;
            }
          }
        }
      }
    } catch (error) {
      stopReason = signal.aborted ? "aborted" : "error";
      failure = error;
    }
    if (signal.aborted) stopReason = "aborted";
    if (stopReason === "error") content = `Error: ${messageOf(failure)}`;
    this.lastTurnHadNativeTools = calls.length > 0;
    return {
      message: {
        role: "assistant",
        content,
        ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
        ...(terminal.durationMs !== undefined ? { durationMs: terminal.durationMs } : {}),
        ...(terminal.responseId !== undefined ? { responseId: terminal.responseId } : {}),
      },
      toolCalls: stopReason === "error" || stopReason === "aborted" ? [] : calls,
      stopReason,
      ...terminal,
      ...(failure !== undefined ? { error: failure } : {}),
    };
  }

}

function isLoopDecision(value: unknown): value is LoopDecision {
  if (typeof value !== "object" || value === null) return false;
  const action = (value as { readonly action?: unknown }).action;
  return action === "continue" || action === "end";
}

function isStopReason(value: unknown): value is AssistantResult["stopReason"] {
  return value === "stop" || value === "length" || value === "error" || value === "aborted";
}

function messageOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return error instanceof Error ? error.message : String(error);
}

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

/** 通用核心工厂；应用层的工具、provider、安全与观测能力通过 options 注入。 */
export function createAgent(options: CoreAgentOptions = {}): Agent {
  return new Agent(options);
}
