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

export interface AgentRunError {
  readonly code: string;
  readonly message: string;
}

/** 运行结果：保留数组调用兼容性，同时提供判别字段，失败不再靠文本嗅探。 */
export interface RunResult extends ReadonlyArray<AgentMessage> {
  readonly ok: boolean;
  readonly error?: AgentRunError;
}

export function createRunResult(messages: readonly AgentMessage[], error?: AgentRunError): RunResult {
  const result = [...messages] as AgentMessage[] & { ok?: boolean; error?: AgentRunError };
  result.ok = error === undefined;
  if (error !== undefined) result.error = error;
  return result as RunResult;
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
