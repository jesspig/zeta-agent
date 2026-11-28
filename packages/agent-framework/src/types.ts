import type { CoeffectKey, Disposer, Effect } from "@zeta-agent/framework";
import type { AgentEvent } from "./runtime/agent";
import type { ToolExecutionMode } from "./tools/types";

export type LayerState = "active" | "degraded" | "unsupported" | "disabled";

export interface Capabilities {
  isolation: LayerState;
  seccomp: LayerState;
  fsConfinement: LayerState;
  auditSink: LayerState;
  egressDefaultDeny: LayerState;
}

export interface EffectMeta {
  label: string;
  children: EffectMeta[];
}

export interface RedactRule {
  readonly match: RegExp | string;
  readonly replace: string;
}

/**
 * 工具执行结果（runtime.md §3.3 契约形状）。
 */
export interface AgentToolResult<D = unknown> {
  readonly content: unknown;
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly usage?: unknown;
  readonly isError?: boolean;
  readonly terminate?: boolean;
}

/**
 * 统一工具契约（T-20 / IF-11，runtime.md §3.3）。
 *
 * - 兼容签名 execute(input, signal) 保持不变：旧工具（含已发布插件）零改造可注册；
 * - 契约签名 execute(id, params, signal, onUpdate) 由 executeDetailed 承载，
 *   管线优先使用它——兼容期内二者并存，语义统一由本类型约束；
 * - replay 语义由持久化插件解释（"never" 不重放 / "safe" 幂等可重放），
 *   框架类型只承载声明，不做解释（T-20 步骤 3）。
 */
export interface AgentTool<P = unknown, D = unknown> {
  readonly name: string;
  /** 模型/界面展示名；缺省回落 name。 */
  readonly label?: string;
  /** 执行前参数投影（兼容 shim 与契约语义统一：校验前把原始参数整形为 P）。 */
  readonly prepareArguments?: (args: unknown) => P;
  /** 机器可读输出形状（只给执行环境，不发给模型）。 */
  readonly outputSchema?: object;
  /** 兼容签名：旧工具与已发布插件继续使用。 */
  readonly execute: (input: P, signal?: AbortSignal) => unknown | Promise<unknown>;
  /** 契约签名：带调用 id、流式 onUpdate 与结构化结果（AgentToolResult）。 */
  readonly executeDetailed?: (
    id: string,
    params: P,
    signal?: AbortSignal,
    onUpdate?: (result: D) => void
  ) => Promise<AgentToolResult<D>>;
  /** 重放语义钩子：由持久化插件解释；框架仅承载声明。 */
  readonly replay?: "never" | "safe";
  /** 工具声明的执行偏好；统一流水线据此决定整批串行或并行。 */
  readonly executionMode?: ToolExecutionMode;
  /** 暴露面：direct（UI+模型）/ model-only / codemode / deferred / hidden。 */
  readonly exposure?: "direct" | "model-only" | "codemode" | "deferred" | "hidden";
  /** 命名空间（如 mcp.server1）；同 namespace 的工具在展示层分组。 */
  readonly namespace?: string;
  /** 缺省是否随会话激活；未声明按宿主装配默认。 */
  readonly defaultActive?: boolean;
}

export interface EventBus {
  on(name: string, listener: (event: AgentEvent) => void): Disposer;
  emit(name: string, event: AgentEvent): void;
}

export type Converter = (input: unknown) => AgentEvent | undefined;
export type ContextTransform = (context: unknown) => unknown;
/**
 * beforeToolCall 钩子的门禁决策（T-23 / IF-14）：返回即生效——
 * block 拒绝执行、terminate 终止本轮、args 覆盖后续管线的参数视图。
 */
export interface GateDecision {
  readonly block?: boolean;
  readonly reason?: string;
  readonly terminate?: boolean;
  readonly args?: Record<string, unknown>;
}

/** before 钩子：返回 void（无裁决）或 GateDecision（门禁生效）。 */
export type BeforeHook = (event: AgentEvent, signal?: AbortSignal) => void | GateDecision | Promise<void | GateDecision>;

/** addBeforeToolCall 的顺序声明：priority 静态分层；before 声明必须先执行的条目（参与 HookChain 拓扑排序与环检测，成环即插件 FAILED）。 */
export interface BeforeToolCallOptions {
  readonly priority?: number;
  readonly before?: readonly string[];
}
/** after 钩子可返回字段覆盖：facade 会把 content/structuredContent/details 等投影到流水线结果。 */
export type AfterHookResult = {
  readonly content?: unknown;
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly usage?: unknown;
  readonly terminate?: boolean;
};
export type AfterHook = (
  event: AgentEvent,
  signal?: AbortSignal
) => AfterHookResult | void | Promise<AfterHookResult | void>;
export type FinishTurn = (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>;
export type PrepareRequest = (request: unknown, signal?: AbortSignal) => unknown | Promise<unknown>;
export type PrepareNextTurn = (context: unknown, signal?: AbortSignal) => unknown | Promise<unknown>;

export interface QueueSource {
  readonly name: string;
  readonly next: () => unknown | Promise<unknown>;
}

export type StreamFn = (input: unknown) => AsyncIterable<unknown>;

/** core 级可撤销组件（T-24，与 framework Context 的 use 语义对齐的最小面）。 */
export interface CoreContextComponent {
  readonly name: string;
  readonly apply: () => (() => void) | void;
}

export interface CoreContextLike {
  get<T>(key: CoeffectKey<T>): T;
  effect(callback: (ctx: CoreContextLike) => Effect, label?: string): Disposer;
  /** 注册可撤销组件：apply 立即执行，返回值（逆操作）按 LIFO 撤销。 */
  use(component: CoreContextComponent): Disposer;
  /** 写入 coeffect 值（get 可读；base context 优先级更高）。 */
  set<T>(key: CoeffectKey<T>, value: T): void;
  /** 登记运行时逆操作（LIFO 撤销）。 */
  onDispose(fn: () => void): Disposer;
}

export interface AgentPluginApi {
  registerTool(tool: AgentTool<never>): () => void;
  onEvent(handler: (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>): () => void;
  addConverter(fn: Converter): () => void;
  addContextTransform(fn: ContextTransform): () => void;
  addBeforeToolCall(fn: BeforeHook, options?: BeforeToolCallOptions): () => void;
  addAfterToolCall(fn: AfterHook): () => void;
  addTurnBoundary(fn: FinishTurn): () => void;
  addPrepareRequest(fn: PrepareRequest): () => void;
  addPrepareNextTurn(fn: PrepareNextTurn): () => void;
  provideSteering(source: QueueSource): () => void;
  provideFollowUp(source: QueueSource): () => void;
  provideStreamFn(fn: StreamFn): () => void;
  declareToolLoadout(tools: AgentTool<never>[]): void;
  useContext(): CoreContextLike | undefined;
  readonly events: EventBus;
  capabilities(): Capabilities;
  onEffect(handler: (meta: EffectMeta) => void): () => void;
  addRedactor(rule: RedactRule): () => void;
}
