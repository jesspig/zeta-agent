import type { PluginToolParameter } from "../plugins/types";
import type { AgentMessage } from "../runtime/agent";

export type ToolExecutionMode = "sequential" | "parallel";

export type ToolExecutionConfig = ToolExecutionMode | { readonly mode?: ToolExecutionMode };

export interface ToolCall {
  readonly id: string;
  readonly tool?: string;
  readonly name?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly args?: unknown;
  readonly executionMode?: ToolExecutionMode;
  readonly dependsOn?: readonly string[];
}

export type PipelineToolCall = ToolCall & {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
};

export type LoopToolCall = ToolCall & { readonly name: string; readonly args: unknown };


export interface ToolExecutionUpdate {
  readonly partialResult: unknown;
}

export interface JsonSchemaProperty {
  readonly type: "string" | "number" | "boolean" | "object" | "array";
  readonly items?: JsonSchemaProperty;
}

export interface JsonSchemaObject {
  readonly type?: "object";
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export type ToolInputSchema = readonly string[] | JsonSchemaObject;

export function inputSchemaFromParameters(
  parameters: readonly PluginToolParameter[] | undefined
): ToolInputSchema {
  if (parameters === undefined || parameters.length === 0) {
    return { type: "object" };
  }
  const properties: Record<string, JsonSchemaProperty> = {};
  const required: string[] = [];
  for (const parameter of parameters) {
    properties[parameter.name] = { type: parameter.type };
    if (parameter.required === true) required.push(parameter.name);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

export interface ToolRetryPolicy {
  readonly maxAttempts: number;
  readonly delayMs?: number;
}

export interface ToolBudgets {
  readonly maxOutputChars?: number;
  readonly maxToolCalls?: number;
  readonly maxTurns?: number;
}

export interface ToolCleanupContext {
  readonly callId: string;
  readonly tool: string;
  readonly output: unknown;
}

export type ToolCompletionSink = (result: ToolResult) => void | Promise<void>;

export interface ToolResult {
  readonly callId: string;
  readonly tool?: string;
  readonly args?: unknown;
  readonly output?: unknown;
  readonly message?: AgentMessage;
  readonly isError?: boolean;
  readonly durationMs?: number;
  readonly reason?: string;
  readonly terminate?: boolean;
  readonly updates?: readonly ToolExecutionUpdate[];
  readonly structuredContent?: unknown;
  readonly details?: unknown;
  readonly usage?: unknown;
  readonly outcome?: "completed" | "cancelled" | "unknown";
  readonly reconciliation?: boolean;
}

export type PipelineToolResult = ToolResult & {
  readonly tool: string;
  readonly output: unknown;
  readonly isError: boolean;
  readonly durationMs: number;
};

export type LoopToolResult = ToolResult & { readonly message: AgentMessage };


export interface ToolDeclarationDelta {
  readonly toolsAdded: readonly string[];
  readonly toolsRemoved: readonly string[];
  readonly messages: readonly AgentMessage[];
}

export function toolName(call: ToolCall): string {
  return call.tool ?? call.name ?? "";
}

export function toolInput(call: ToolCall): unknown {
  return call.input ?? call.args ?? {};
}

export function normalizeToolArgs(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Readonly<Record<string, unknown>>;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Readonly<Record<string, unknown>>;
      }
    } catch {
    }
  }
  return {};
}

export function createToolResultMessage(call: ToolCall, result: ToolResult): ToolResult {
  if (result.message !== undefined) return result;
  return {
    ...result,
    message: {
      role: "toolResult",
      content: result.output ?? result.reason ?? "",
      toolCallId: call.id,
      toolName: toolName(call),
    },
  };
}

export function shouldTerminateToolBatch(results: readonly ToolResult[]): boolean {
  return results.length > 0 && results.every((result) => result.terminate === true);
}
