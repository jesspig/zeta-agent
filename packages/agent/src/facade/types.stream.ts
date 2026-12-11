import type { AgentMessage, PluginToolParameter } from "@zeta-agent/agent-framework";
import type { OutboundClient } from "@zeta-agent/security";

export type {
  AgentEvent,
  AgentListener,
  AgentMessage,
  AgentState,
  AgentToolCallRecord,
} from "@zeta-agent/agent-framework";

export interface AgentToolCall {
  readonly name: string;
  readonly execute: () => unknown | Promise<unknown>;
}

export type ToolFailure =
  | { readonly ok: false; readonly reason: string; readonly reconciliation?: boolean }
  | { readonly ok: true; readonly value: unknown };

export interface AgentToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: readonly {
    readonly name: string;
    readonly type: PluginToolParameter["type"];
    readonly description: string;
    readonly required?: boolean;
  }[];
  readonly inputSchema?: unknown;
  readonly outputSchema?: unknown;
}


export const AGENT_ERROR_CODES = Object.freeze({
  PROVIDER_FAILED: "AGENT_PROVIDER_FAILED",
  TOOL_FAILED: "AGENT_TOOL_FAILED",
  RUN_FAILED: "AGENT_RUN_FAILED",
} as const);

export type AgentRunErrorCode = (typeof AGENT_ERROR_CODES)[keyof typeof AGENT_ERROR_CODES];

export const TOOL_DECISION_CODES = Object.freeze({
  DENIED: "TOOL_DENIED",
  ASK_REQUIRED: "TOOL_ASK_REQUIRED",
} as const);

export interface AgentRunError {
  readonly code: AgentRunErrorCode;
  readonly message: string;
  readonly retryable?: boolean;
  readonly sourceCode?: string;
}

export type RunResult =
  | { readonly ok: true; readonly messages: readonly AgentMessage[] }
  | { readonly ok: false; readonly messages: readonly AgentMessage[]; readonly error: AgentRunError };

export function createRunResult(messages: readonly AgentMessage[], error?: AgentRunError): RunResult {
  return error === undefined ? { ok: true, messages } : { ok: false, messages, error };
}

interface AgentErrorMessage extends AgentMessage {
  readonly errorCode: AgentRunErrorCode;
  readonly retryable?: boolean;
}

export function isAgentErrorMessage(message: AgentMessage): message is AgentErrorMessage {
  return message.role === "assistant" && "errorCode" in message;
}
export type AgentStopReason = "stop" | "length" | "error" | "aborted";

export interface AgentUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly [key: string]: unknown;
}

export interface AgentStreamError {
  readonly code: string;
  readonly message: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly provider?: string;
  readonly responseId?: string;
}

export type AgentStreamChunk =
  | string
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | {
      readonly type: "tool_call";
      readonly id?: string;
      readonly name: string;
      readonly arguments?: string;
    }
  | {
      readonly type: "done";
      readonly stopReason: AgentStopReason;
      readonly usage?: AgentUsage;
      readonly durationMs?: number;
      readonly responseId?: string;
    }
  | {
      readonly type: "error";
      readonly error: AgentStreamError;
      readonly durationMs?: number;
      readonly responseId?: string;
    };

export interface AgentStreamRequest {
  readonly messages: readonly AgentMessage[];
  readonly provider?: string;
  readonly model?: string;
  readonly tools?: readonly AgentToolSchema[];
  readonly reasoningEffort?: string;
  readonly signal?: AbortSignal;
}

export type AgentStreamFn = (request: AgentStreamRequest) => AsyncIterable<AgentStreamChunk>;

export interface AgentProviderConfig {
  readonly provider: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly outbound?: OutboundClient;
}
