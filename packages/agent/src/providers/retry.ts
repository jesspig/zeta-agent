import { MAX_RETRY_DELAY_MS } from "@zeta-agent/agent-framework";
import type { AgentStreamChunk, AgentStreamError, AgentStreamFn } from "../facade";

export type ProviderErrorKind = "rate_limit" | "server" | "timeout" | "network" | "auth" | "invalid_request" | "aborted" | "unknown";

export interface ClassifiedProviderError {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly error: AgentStreamError;
}

export interface ProviderRetryOptions {
  readonly maxRetries?: number;
  readonly initialDelayMs?: number;
  readonly maxBackoffMs?: number;
  readonly sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  readonly now?: () => number;
  readonly random?: () => number;
  /** T-17 分层预算：不可达（network）独立限次；与通用 maxRetries 分开计数。 */
  readonly unreachableMaxRetries?: number;
  /** T-17 分层预算：timeout 独立限次。 */
  readonly timeoutMaxRetries?: number;
  /** T-17 retryOneShot：无论 maxRetries，最多补试一次。 */
  readonly retryOneShot?: boolean;
}

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

export function classifyProviderError(value: unknown): ClassifiedProviderError {
  const record = recordOf(value);
  const nested = recordOf(record.error);
  const status = typeof record.status === "number" ? record.status : typeof nested.status === "number" ? nested.status : undefined;
  const rawCode = typeof record.code === "string" ? record.code : typeof nested.code === "string" ? nested.code : "unknown";
  const code = rawCode.toLowerCase();
  let kind: ProviderErrorKind = "unknown";
  if (code.includes("abort")) kind = "aborted";
  else if (status === 401 || status === 403 || code.includes("auth")) kind = "auth";
  else if (code.includes("content_policy") || code.includes("contentpolicy")) kind = "invalid_request";
  else if (status === 429 || code.includes("rate_limit") || code.includes("quota")) kind = "rate_limit";
  else if (status !== undefined && status >= 500 || code.includes("server") || code.includes("internal")) kind = "server";
  else if (status === 408 || code.includes("timeout") || code.includes("timed_out")) kind = "timeout";
  else if (code.includes("network") || code.includes("fetch") || code.includes("connection")) kind = "network";
  else if (status !== undefined && status >= 400 && status < 500 || code.includes("invalid")) kind = "invalid_request";
  const retryable = kind === "rate_limit" || kind === "server" || kind === "timeout" || kind === "network"
    || (status !== undefined && RETRYABLE_STATUSES.has(status));
  const message = typeof record.message === "string" ? record.message : typeof nested.message === "string" ? nested.message : value instanceof Error ? value.message : String(value);
  return {
    kind,
    retryable: kind !== "aborted" && retryable,
    error: {
      code: kind === "unknown" ? rawCode : kind,
      message,
      ...(status !== undefined ? { status } : {}),
      ...(typeof record.retryAfterMs === "number" ? { retryAfterMs: record.retryAfterMs } : {}),
      ...(typeof record.provider === "string" ? { provider: record.provider } : {}),
      ...(typeof record.responseId === "string" ? { responseId: record.responseId } : {}),
    },
  };
}

export function parseRetryAfter(value: string | number | null | undefined, now = Date.now()): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value * 1000 : undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

export function retryDelayMs(
  attempt: number,
  error: AgentStreamError,
  options: ProviderRetryOptions = {},
): number {
  const initial = options.initialDelayMs ?? 250;
  const maximum = options.maxBackoffMs ?? 30_000;
  const exponential = Math.min(maximum, initial * 2 ** Math.max(0, attempt));
  const jitter = (options.random?.() ?? 0.5) * Math.min(100, exponential);
  // T-17：retry-after 与指数退避统一钳位 15min（防恶意/时钟漂移造成无界等待）。
  return Math.min(maximum, MAX_RETRY_DELAY_MS, Math.max(0, error.retryAfterMs ?? exponential + jitter));
}

export async function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) throw new DOMException("ABORTED", "AbortError");
  if (delayMs <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException("ABORTED", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function errorChunk(error: AgentStreamError): AgentStreamChunk {
  return { type: "error", error };
}

/**
 * 只在尚未对外产出内容/工具调用时重试，避免重复文本与副作用。
 * T-17 分层预算：network/timeout 类按独立限次计数（默认各 1 次）；
 * retryOneShot 模式下无论 maxRetries 只补试一次——防重试风暴。
 */
export function withProviderRetry(streamFn: AgentStreamFn, options: ProviderRetryOptions = {}): AgentStreamFn {
  const maxRetries = Math.max(0, options.maxRetries ?? 3);
  const sleep = options.sleep ?? sleepWithAbort;
  return async function* (request) {
    const isAborted = (): boolean => request.signal?.aborted === true;
    const kindCounts = new Map<ProviderErrorKind, number>();
    let oneShotSpent = false;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      let emitted = false;
      try {
        if (isAborted()) throw new DOMException("ABORTED", "AbortError");
        let terminal: boolean = false;
        for await (const chunk of streamFn(request)) {
          if (isAborted()) throw new DOMException("ABORTED", "AbortError");
          if (typeof chunk === "object" && chunk.type === "error") throw chunk.error;
          if (typeof chunk === "object" && chunk.type === "done") {
            terminal = true;
            yield chunk;
            return;
          }
          if (typeof chunk !== "string" || chunk.length > 0) emitted = true;
          yield chunk;
        }
        if (!terminal) {
          // EOF 未伴随 provider 终态不得伪装成功；abort 仍按取消归一化，避免误报计费。
          yield isAborted()
            ? { type: "done", stopReason: "aborted" }
            : errorChunk({ code: "incomplete_stream", message: "no_completion", provider: typeof request.provider === "string" ? request.provider : undefined });
          return;
        }
      } catch (value) {
        const classified = classifyProviderError(value);
        const error = isAborted()
          ? { code: "aborted", message: "ABORTED" }
          : classified.error;
        if (isAborted() || error.code === "aborted" || emitted || !classified.retryable || attempt >= maxRetries) {
          yield errorChunk(error);
          return;
        }
        // 分层预算：类别独立计数；预算耗尽即终态失败（重试风暴由预算熔断）。
        const kind = classified.kind;
        if (options.retryOneShot === true) {
          if (oneShotSpent) {
            yield errorChunk(error);
            return;
          }
          oneShotSpent = true;
        } else {
          const budget =
            kind === "network"
              ? options.unreachableMaxRetries ?? Number.POSITIVE_INFINITY
              : kind === "timeout"
                ? options.timeoutMaxRetries ?? Number.POSITIVE_INFINITY
                : Number.POSITIVE_INFINITY;
          const used = kindCounts.get(kind) ?? 0;
          if (used >= budget) {
            yield errorChunk(error);
            return;
          }
          kindCounts.set(kind, used + 1);
        }
        try {
          await sleep(retryDelayMs(attempt, error, options), request.signal);
        } catch {
          yield errorChunk({ code: "aborted", message: "ABORTED" });
          return;
        }
      }
    }
  };
}
