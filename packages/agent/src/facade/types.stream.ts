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
  /** MCP 等插件的原始 JSON Schema 原样透传给 provider：嵌套对象/数组、required、description 不扁平化、不丢弃。 */
  readonly inputSchema?: unknown;
  readonly outputSchema?: unknown;
}

/** provider 流式块：纯文本字符串为兼容形态；对象形态携带推理与工具调用。 */

/** 三类运行失败：provider、tool、run；不使用文本作为判定依据。 */
export const AGENT_ERROR_CODES = Object.freeze({
  PROVIDER_FAILED: "AGENT_PROVIDER_FAILED",
  TOOL_FAILED: "AGENT_TOOL_FAILED",
  RUN_FAILED: "AGENT_RUN_FAILED",
} as const);

export type AgentRunErrorCode = (typeof AGENT_ERROR_CODES)[keyof typeof AGENT_ERROR_CODES];

/** 工具裁决的可观察结果码：拒绝与需确认是两个不同状态。 */
export const TOOL_DECISION_CODES = Object.freeze({
  DENIED: "TOOL_DENIED",
  ASK_REQUIRED: "TOOL_ASK_REQUIRED",
} as const);

export interface AgentRunError {
  readonly code: AgentRunErrorCode;
  readonly message: string;
  readonly retryable?: boolean;
  /** provider 原始结构化码；仅作诊断，绝不参与判定。 */
  readonly sourceCode?: string;
}

/** 严格判别联合：失败分支必带结构化 error，成功分支没有 error 字段。 */
export type RunResult =
  | { readonly ok: true; readonly messages: readonly AgentMessage[] }
  | { readonly ok: false; readonly messages: readonly AgentMessage[]; readonly error: AgentRunError };

export function createRunResult(messages: readonly AgentMessage[], error?: AgentRunError): RunResult {
  return error === undefined ? { ok: true, messages } : { ok: false, messages, error };
}

/** provider 失败时 assistant 消息上带结构化错误码，供 usage 汇总等非文本消费者读取。 */
export interface AgentErrorMessage extends AgentMessage {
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
      /** JSON 字符串形式的参数。 */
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
  /** broker 路由使用的显式 provider；省略时按 model 前缀或 routes 解析。 */
  readonly provider?: string;
  /** broker 路由使用的模型引用；具体 provider 适配器仍使用各自构造配置。 */
  readonly model?: string;
  /** 本轮可用的工具 schema；provider 据此发送原生 function calling。 */
  readonly tools?: readonly AgentToolSchema[];
  /** 思考强度档位（如 low/medium/high/xhigh），由 provider 映射到原生字段。 */
  readonly reasoningEffort?: string;
  /** 本轮取消信号；provider 应传给 fetch 并在提前退出时释放 reader。 */
  readonly signal?: AbortSignal;
}

export type AgentStreamFn = (request: AgentStreamRequest) => AsyncIterable<AgentStreamChunk>;

/** createProviderStreamFn 的 facade 投影；凭据由 Agent 注入，调用方无需重复传递。 */
export interface AgentProviderConfig {
  readonly provider: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly outbound?: OutboundClient;
}
