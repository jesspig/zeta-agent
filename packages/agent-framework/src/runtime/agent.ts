export interface AgentToolCallRecord {
  readonly id: string;
  readonly name: string;
  /** JSON 字符串形式的参数（与 OpenAI tool_calls.function.arguments 对齐）。 */
  readonly arguments: string;
}

/** provider 计费快照；token 字段为规范化后的稳定形状，其余字段原样保留。 */
export interface UsageSnapshot {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly [key: string]: unknown;
}

export interface AgentMessage {
  readonly role: "system" | "user" | "assistant" | "toolResult";
  readonly content: unknown;
  /** 助手推理/思考内容（provider 原生 reasoning 或 thinking 块）。 */
  readonly thinking?: string;
  /** 助手消息发起的工具调用，供多轮工具协议回传给模型。 */
  readonly toolCalls?: readonly AgentToolCallRecord[];
  /** toolResult 对应的调用 id。 */
  readonly toolCallId?: string;
  /** toolResult 对应的工具名。 */
  readonly toolName?: string;
  /** 仅来自 provider 的 done 终态；错误/重试不携带，避免重复计费。 */
  readonly usage?: UsageSnapshot;
  readonly durationMs?: number;
  readonly responseId?: string;
}

function sumUsageField(usage: UsageSnapshot | undefined, key: "inputTokens" | "outputTokens" | "totalTokens"): number {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** token 计数按字段求和；未知字段保留最后一份，避免不同 provider 的扩展键被丢弃。 */
export function mergeUsage(base: UsageSnapshot | undefined, next: UsageSnapshot | undefined): UsageSnapshot | undefined {
  if (base === undefined) return next;
  if (next === undefined) return base;
  return {
    ...base,
    ...next,
    inputTokens: sumUsageField(base, "inputTokens") + sumUsageField(next, "inputTokens"),
    outputTokens: sumUsageField(base, "outputTokens") + sumUsageField(next, "outputTokens"),
    totalTokens: sumUsageField(base, "totalTokens") + sumUsageField(next, "totalTokens"),
  };
}

/** 从 committed transcript 回放 usage；只计 assistant 消息的 done 终态。 */
export function aggregateUsage(messages: readonly AgentMessage[]): UsageSnapshot | undefined {
  let usage: UsageSnapshot | undefined;
  let durationMs: number | undefined;
  let responseId: string | undefined;
  for (const message of messages) {
    if (message.role !== "assistant" || message.usage === undefined) continue;
    usage = mergeUsage(usage, message.usage);
    if (typeof message.durationMs === "number") durationMs = (durationMs ?? 0) + message.durationMs;
    if (typeof message.responseId === "string") responseId = message.responseId;
  }
  return usage === undefined ? undefined : { ...usage, ...(durationMs === undefined ? {} : { durationMs }), ...(responseId === undefined ? {} : { responseId }) };
}

export interface AssistantMessageEvent {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface ToolResultMessage extends AgentMessage {
  readonly toolCallId?: string;
}

export type AgentEvent =
  | { readonly type: "agent_start" }
  /** messages 仅包含本次 run 新增消息；完整 transcript 始终由 state.messages 持有。 */
  | { readonly type: "agent_end"; readonly messages: readonly AgentMessage[] }
  | { readonly type: "turn_start" }
  | { readonly type: "turn_end"; readonly message: AgentMessage; readonly toolResults: readonly ToolResultMessage[] }
  | { readonly type: "message_start"; readonly message: AgentMessage }
  | { readonly type: "message_update"; readonly message: AgentMessage; readonly assistantMessageEvent: AssistantMessageEvent }
  | { readonly type: "message_end"; readonly message: AgentMessage }
  | { readonly type: "tool_execution_start"; readonly toolCallId: string; readonly toolName: string; readonly args: unknown }
  | { readonly type: "tool_execution_update"; readonly toolCallId: string; readonly toolName: string; readonly args: unknown; readonly partialResult: unknown }
  | { readonly type: "tool_execution_end"; readonly toolCallId: string; readonly toolName: string; readonly args?: unknown; readonly result: unknown; readonly isError: boolean; readonly durationMs?: number }
  | { readonly type: "run_error"; readonly error: { readonly code: string; readonly message: string } }

export const AGENT_EVENT_TYPES = [
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "message_end",
  "tool_execution_start",
  "tool_execution_update",
  "tool_execution_end",
  "run_error",
] as const satisfies readonly AgentEvent["type"][];

export interface AgentState {
  readonly systemPrompt: string;
  readonly isStreaming: boolean;
  readonly streamingMessage?: AgentMessage;
  readonly pendingToolCalls: ReadonlySet<string>;
  readonly messages: readonly AgentMessage[];
  readonly errorMessage?: string;
  /** session 级计费聚合，仅由 assistant 的 done 终态累加。 */
  readonly usage?: UsageSnapshot;
  readonly durationMs?: number;
  readonly responseId?: string;
  /** 当前模型（runtime.md §3.2 公开形状）；framework 层持有最小描述符，不依赖 provider 包。 */
  readonly model?: ModelDescriptor;
  /** 思考级别（off/low/medium/high）；由装配层显式设置。 */
  readonly thinkingLevel?: ThinkingLevel;
  /** 本会话可用工具；赋值经 slice() 拷贝（见 withTools），外部突变不影响 state。 */
  readonly tools?: readonly AgentToolRef[];
}

/** 模型最小描述符：provider/model 标识 + 展示名；运行时 client 由装配层持有。 */
export interface ModelDescriptor {
  readonly providerId: string;
  readonly modelId: string;
  readonly label?: string;
}

/** 思考级别（runtime.md §3.2）；off 为默认关闭。 */
export type ThinkingLevel = "off" | "low" | "medium" | "high";

/** 工具最小引用面：状态层只登记名称与描述，执行句柄由工具管线解析。 */
export interface AgentToolRef {
  readonly name: string;
  readonly description?: string;
}

export function createInitialState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    systemPrompt: "",
    isStreaming: false,
    pendingToolCalls: new Set<string>(),
    messages: [],
    ...overrides,
  };
}

/**
 * tools 赋值（runtime.md §3.2：赋值 slice() 拷贝）——外部对原数组的 push/splice
 * 不影响 state；state.tools 上的突变同样不回灌原数组。
 */
export function withTools<T extends AgentState>(state: T, tools: readonly AgentToolRef[]): T {
  return { ...state, tools: tools.slice() };
}

/** messages 赋值：同 slice() 拷贝语义（直接 push 返回的数组不改变当前 state）。 */
export function withMessages<T extends AgentState>(state: T, messages: readonly AgentMessage[]): T {
  return { ...state, messages: messages.slice() };
}

/** model/thinkingLevel 赋值：值语义字段，浅拷贝 state 即可。 */
export function withModel<T extends AgentState>(state: T, model: ModelDescriptor, thinkingLevel?: ThinkingLevel): T {
  return { ...state, model, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
}

/**
 * systemPrompt 由 transcript system 消息回放（runtime.md §3.2）：
 * content 为 string 直接取用；结构化 content 提取 text 型片段。
 */
export function replaySystemPrompt(messages: readonly AgentMessage[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role !== "system") continue;
    if (typeof message.content === "string") {
      if (message.content.length > 0) parts.push(message.content);
      continue;
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        const record = part as { type?: unknown; text?: unknown };
        if (record?.type === "text" && typeof record.text === "string" && record.text.length > 0) {
          parts.push(record.text);
        }
      }
    }
  }
  return parts.join("\n\n");
}

export function reduceState(state: AgentState, event: AgentEvent): AgentState {
  switch (event.type) {
    case "agent_start":
      return { ...state, isStreaming: false, streamingMessage: undefined, pendingToolCalls: new Set<string>(), errorMessage: undefined };
    case "agent_end":
      // 运行已终止：清空本运行的待处理工具；newMessages 不替换已归约的 transcript。
      return { ...state, isStreaming: false, streamingMessage: undefined, pendingToolCalls: new Set<string>() };
    case "turn_start":
      return { ...state, isStreaming: false, streamingMessage: undefined };
    case "turn_end":
      return { ...state, isStreaming: false, streamingMessage: undefined };
    case "message_start":
      return { ...state, isStreaming: true, streamingMessage: event.message };
    case "message_update":
      return { ...state, isStreaming: true, streamingMessage: event.message };
    case "message_end": {
      const message = event.message;
      const billable = message.role === "assistant" && message.usage !== undefined;
      const usage = billable ? mergeUsage(state.usage, message.usage) : state.usage;
      const durationMs = billable && typeof message.durationMs === "number"
        ? (state.durationMs ?? 0) + message.durationMs
        : state.durationMs;
      const responseId = billable && typeof message.responseId === "string" ? message.responseId : state.responseId;
      const messages = [...state.messages, message];
      return {
        ...state,
        isStreaming: false,
        streamingMessage: undefined,
        messages,
        // system 消息落盘时 systemPrompt 由 transcript 回放（构造参数兼容：无 system
        // 消息时保留 createInitialState 注入的初始值）。
        ...(message.role === "system" ? { systemPrompt: replaySystemPrompt(messages) } : {}),
        ...(usage === undefined ? {} : { usage }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(responseId === undefined ? {} : { responseId }),
      };
    }
    case "tool_execution_start": {
      const pendingToolCalls = new Set(state.pendingToolCalls);
      pendingToolCalls.add(event.toolCallId);
      return { ...state, pendingToolCalls };
    }
    case "run_error":
      return { ...state, errorMessage: event.error.message };
    case "tool_execution_update":
      return state;
    case "tool_execution_end": {
      const pendingToolCalls = new Set(state.pendingToolCalls);
      pendingToolCalls.delete(event.toolCallId);
      return { ...state, pendingToolCalls, errorMessage: event.isError ? String(event.result) : state.errorMessage };
    }
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

export type AgentListener = (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>;

export interface EventStream {
  getState(): AgentState;
  subscribe(listener: AgentListener): () => void;
  emit(event: AgentEvent, signal?: AbortSignal): Promise<void>;
  waitForIdle(): Promise<void>;
  /** 清空状态与在途等待，保留订阅者；可传入恢复后的基线状态供会话重绑定使用。 */
  reset(next?: AgentState): void;
  readonly listenerCount: number;
}

export function createEventStream(initial: AgentState = createInitialState()): EventStream {
  let state = initial;
  let listeners: AgentListener[] = [];
  const inFlight = new Set<Promise<void>>();
  const idleWaiters: Array<() => void> = [];

  function flushIdle(): void {
    if (inFlight.size !== 0) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  async function dispatch(event: AgentEvent, signal?: AbortSignal): Promise<void> {
    for (const listener of [...listeners]) await listener(event, signal);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        listeners = listeners.filter((item) => item !== listener);
      };
    },
    emit(event, signal) {
      state = reduceState(state, event);
      const pending = dispatch(event, signal);
      inFlight.add(pending);
      void pending.then(
        () => {
          inFlight.delete(pending);
          flushIdle();
        },
        () => {
          inFlight.delete(pending);
          flushIdle();
        }
      );
      return pending;
    },
    waitForIdle() {
      if (inFlight.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },
    reset(next) {
      state = next ?? createInitialState();
      inFlight.clear();
      for (const resolve of idleWaiters.splice(0)) resolve();
    },
    get listenerCount() {
      return listeners.length;
    },
  };
}
