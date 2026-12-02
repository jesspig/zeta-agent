import { normalizeToolArgs, toolInput, toolName, type JsonSchemaObject, type JsonSchemaProperty } from "./types";
import type { ToolDescriptor, ToolUpdate } from "./tool-registry";
import type { ToolCall, ToolResult, BatchContext, BeforeToolCallInput, BeforeToolCallResult, AfterToolCallInput, AfterToolCallResult, ToolAuditEvent } from "./pipeline-types";

function valueMatchesSchema(value: unknown, property: JsonSchemaProperty): boolean {
  switch (property.type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value) &&
        (property.items === undefined || value.every((item) => valueMatchesSchema(item, property.items!)));
    default:
      return false;
  }
}

export function validateInput(tool: ToolDescriptor, input: unknown): void {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("TOOL_INPUT_NOT_OBJECT");
  }
  const record = input as Record<string, unknown>;
  const schema = tool.inputSchema;
  if (Array.isArray(schema)) {
    const allowed = new Set(schema);
    for (const key of Object.keys(record)) {
      if (!allowed.has(key)) throw new Error(`TOOL_INPUT_EXTRA_FIELD: ${key}`);
    }
    return;
  }
  const objectSchema = schema as JsonSchemaObject;
  const properties = objectSchema.properties ?? {};
  const allowExtra = objectSchema.additionalProperties !== false;
  for (const key of Object.keys(record)) {
    const property = properties[key];
    if (property === undefined) {
      if (!allowExtra) throw new Error(`TOOL_INPUT_EXTRA_FIELD: ${key}`);
      continue;
    }
    if (!valueMatchesSchema(record[key], property)) throw new Error(`TOOL_INPUT_TYPE: ${key}`);
  }
  for (const key of objectSchema.required ?? []) {
    if (!(key in record)) throw new Error(`TOOL_INPUT_REQUIRED: ${key}`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class ToolTimeoutError extends Error {
  constructor() {
    super("TOOL_TIMEOUT");
    this.name = "ToolTimeoutError";
  }
}

function errorResult(call: ToolCall, reason: string, startedAt: number, endedAt: number): ToolResult {
  // 字符串输出让 String(content) 仍能读到原因，兼容旧调用方的文本断言。
  const output = reason;
  return {
    callId: call.id,
    tool: toolName(call),
    args: toolInput(call),
    output,
    isError: true,
    durationMs: Math.max(0, endedAt - startedAt),
    reason,
    message: {
      role: "toolResult",
      content: output,
      toolCallId: call.id,
      toolName: toolName(call),
    },
  };
}

function rejectCall(
  call: ToolCall,
  reason: string,
  startedAt: number,
  endedAt: number,
  ctx: BatchContext,
  phase: ToolAuditEvent["phase"],
  args: Readonly<Record<string, unknown>>
): ToolResult {
  ctx.audit?.({ call, tool: toolName(call), args, reason, phase });
  return errorResult(call, reason, startedAt, endedAt);
}

interface MutableBefore {
  block?: boolean;
  reason?: string;
  terminate?: boolean;
  args?: Readonly<Record<string, unknown>>;
}

interface MutableAfter {
  content?: unknown;
  details?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
  usage?: unknown;
  terminate?: boolean;
}

function toArray<T>(value: T | readonly T[] | undefined): readonly T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value as T];
}

function pickBefore(value: unknown): MutableBefore {
  if (typeof value !== "object" || value === null) return {};
  const record = value as Record<string, unknown>;
  const result: MutableBefore = {};
  if (typeof record.block === "boolean") result.block = record.block;
  if (typeof record.reason === "string") result.reason = record.reason;
  if (typeof record.terminate === "boolean") result.terminate = record.terminate;
  if (typeof record.args === "object" && record.args !== null) result.args = normalizeToolArgs(record.args);
  return result;
}

function pickAfter(value: unknown): MutableAfter {
  if (typeof value !== "object" || value === null) return {};
  const record = value as Record<string, unknown>;
  const result: MutableAfter = {};
  for (const key of ["content", "details", "structuredContent", "usage"] as const) {
    if (key in record) result[key] = record[key];
  }
  if (typeof record.isError === "boolean") result.isError = record.isError;
  if (typeof record.terminate === "boolean") result.terminate = record.terminate;
  return result;
}

async function runBeforeHooks(
  input: BeforeToolCallInput,
  ctx: BatchContext,
  signal?: AbortSignal
): Promise<MutableBefore> {
  let merged: MutableBefore = {};
  if (ctx.manager !== undefined) {
    const eventLike = {
      ...input,
      type: "tool_execution_start",
      toolCallId: input.call.id,
      toolName: input.tool,
    };
    const value = await ctx.manager.run<unknown>("beforeToolCall", eventLike, signal, { failClosed: true });
    merged = { ...merged, ...pickBefore(value) };
  }
  for (const hook of toArray(ctx.beforeToolCall)) {
    const value = await hook({ ...input, args: merged.args ?? input.args }, signal);
    merged = { ...merged, ...pickBefore(value) };
  }
  return merged;
}

async function runAfterHooks(
  input: AfterToolCallInput,
  ctx: BatchContext,
  signal?: AbortSignal
): Promise<MutableAfter> {
  let merged: MutableAfter = {};
  if (ctx.manager !== undefined) {
    const eventLike = {
      ...input,
      type: "tool_execution_end",
      toolCallId: input.call.id,
      toolName: toolName(input.call),
      result: input.output,
      isError: input.isError,
    };
    const value = await ctx.manager.run<unknown>("afterToolCall", eventLike, signal, { failClosed: true });
    merged = { ...merged, ...pickAfter(value) };
  }
  for (const hook of toArray(ctx.afterToolCall)) {
    const value = await hook(input, signal);
    merged = { ...merged, ...pickAfter(value) };
  }
  return merged;
}

export { errorMessage, ToolTimeoutError, errorResult, rejectCall, runBeforeHooks, runAfterHooks, type MutableAfter };
