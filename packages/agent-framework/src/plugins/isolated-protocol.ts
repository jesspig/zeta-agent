import type { InvokeMessage, ResultMessage } from "./isolated-evaluator";

export type { InvokeMessage, ResultMessage };

export function isResultMessage(value: unknown): value is ResultMessage {
  return typeof value === "object" && value !== null && (value as { t?: unknown }).t === "result";
}

export function isInvokeMessage(value: unknown): value is InvokeMessage {
  return typeof value === "object" && value !== null && (value as { t?: unknown }).t === "invokeResult";
}

export function safeInput(value: unknown): unknown {
  if (value === undefined) return null;
  try { return JSON.parse(JSON.stringify(value)); } catch { return String(value); }
}
