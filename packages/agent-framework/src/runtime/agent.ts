export interface AgentToolCallRecord {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

export interface UsageSnapshot {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly [key: string]: unknown;
}

export interface AgentMessage {
  readonly role: "system" | "user" | "assistant" | "toolResult";
  readonly content: unknown;
  readonly thinking?: string;
  readonly toolCalls?: readonly AgentToolCallRecord[];
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly usage?: UsageSnapshot;
  readonly durationMs?: number;
  readonly responseId?: string;
}

function sumUsageField(usage: UsageSnapshot | undefined, key: "inputTokens" | "outputTokens" | "totalTokens"): number {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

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
  readonly usage?: UsageSnapshot;
  readonly durationMs?: number;
  readonly responseId?: string;
  readonly model?: ModelDescriptor;
  readonly thinkingLevel?: ThinkingLevel;
  readonly tools?: readonly AgentToolRef[];
}

export interface ModelDescriptor {
  readonly providerId: string;
  readonly modelId: string;
  readonly label?: string;
}

export type ThinkingLevel = "off" | "low" | "medium" | "high";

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

export function withTools<T extends AgentState>(state: T, tools: readonly AgentToolRef[]): T {
  return { ...state, tools: tools.slice() };
}

export function withMessages<T extends AgentState>(state: T, messages: readonly AgentMessage[]): T {
  return { ...state, messages: messages.slice() };
}

export function withModel<T extends AgentState>(state: T, model: ModelDescriptor, thinkingLevel?: ThinkingLevel): T {
  return { ...state, model, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
}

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
