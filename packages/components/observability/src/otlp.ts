import { randomBytes } from "node:crypto";
import {
  createEgressPolicy,
  egressRuleFromUrl,
  resolveOutboundFetch,
  type DnsGate,
  type EgressEnforcer,
  type EgressHopRecord,
  type EgressPolicy,
  type EgressPolicyOptions,
  type EgressTransport,
  type OutboundClient,
} from "@zeta-agent/security";
import type { AsyncOtlpExporter, ExportResult, LogMessage } from "./index";

// ── 真实 OTLP/HTTP wire ────────────────────────────────────────────────────
// 这里不是 seam：exporter 实际向 endpoint 发出 HTTP POST，fixture server 可校验
// method/path/content-type 与 body 字节。失败由调用方（resolveLogSink/采集器）旁路。

export interface OtlpWireOptions {
  readonly endpoint: string;
  /** 已受 egress gateway 约束的客户端；所有遥测 POST 只经它的 fetch 发出。 */
  readonly outbound?: OutboundClient;
  /** 底层 transport：仅作为 resolveOutboundFetch 的入参，绝不直接用于遥测请求。 */
  readonly fetchImpl?: typeof fetch;
  /** 未注入 outbound 时的策略；缺省只放行 endpoint 自身。 */
  readonly egress?: EgressPolicy | EgressPolicyOptions;
  readonly dns?: DnsGate;
  readonly enforcers?: readonly EgressEnforcer[];
  readonly transport?: EgressTransport;
  readonly requirePinnedAddress?: boolean;
  readonly onHop?: (record: EgressHopRecord) => void;
  readonly serviceName?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** 导出失败的可观测出口；结果仍由 export 的 Promise 明确返回。 */
  readonly onAsyncFailure?: (error: Error) => void;
}

export interface OtlpSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly attributes?: Readonly<Record<string, string>>;
}

export interface SpanExporter {
  export(spans: readonly OtlpSpan[]): void;
}

export interface AsyncSpanExporter extends SpanExporter {
  export(spans: readonly OtlpSpan[]): Promise<ExportResult>;
}

function otlpResource(serviceName: string): Record<string, unknown> {
  return {
    resource: {
      attributes: [{ key: "service.name", value: { stringValue: serviceName } }],
    },
  };
}

export function hexId(bytes: number): string {
  let value = randomBytes(bytes).toString("hex");
  while (/^0+$/.test(value)) value = randomBytes(bytes).toString("hex");
  return value;
}

export function nanoClock(): () => string {
  const origin = process.hrtime.bigint();
  const wall = BigInt(Date.now()) * 1_000_000n;
  return () => (wall + (process.hrtime.bigint() - origin)).toString();
}

const EXPORT_OK: ExportResult = Object.freeze({ ok: true });

export function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (typeof value === "object" && value !== null || typeof value === "function") &&
    typeof (value as { readonly then?: unknown }).then === "function";
}

export function isExportResult(value: unknown): value is ExportResult {
  return typeof value === "object" && value !== null && "ok" in value &&
    typeof (value as { readonly ok?: unknown }).ok === "boolean";
}

function retryAfterMs(reply: Response): number | undefined {
  const value = reply.headers.get("retry-after");
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500 && status <= 599;
}

function reportAsyncFailure(options: OtlpWireOptions, error: Error): void {
  try {
    options.onAsyncFailure?.(error);
  } catch {
    // 观测回调故障不得改变 export 的明确结果。
  }
}

/** 遥测出口只有两条受控路径：注入的 OutboundClient，或由 endpoint 推导策略后包装的 fetch。 */
function resolveOtlpFetch(endpoint: string, options: OtlpWireOptions): typeof fetch {
  if (options.outbound !== undefined) return options.outbound.fetch;
  return resolveOutboundFetch({
    egress: options.egress ?? createEgressPolicy({ allow: [egressRuleFromUrl(endpoint)] }),
    fetch: options.fetchImpl ?? fetch,
    ...(options.dns === undefined ? {} : { dns: options.dns }),
    ...(options.enforcers === undefined ? {} : { enforcers: options.enforcers }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.requirePinnedAddress === undefined ? {} : { requirePinnedAddress: options.requirePinnedAddress }),
    ...(options.onHop === undefined ? {} : { onHop: options.onHop }),
  });
}

async function postOtlp(
  endpoint: string,
  body: unknown,
  options: OtlpWireOptions,
  failureCode: "OTLP_EXPORT_FAILED" | "OTLP_SPAN_EXPORT_FAILED",
): Promise<ExportResult> {
  const send = resolveOtlpFetch(endpoint, options);
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("OTLP timeoutMs must be a positive finite number");
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const reply = await send(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...(options.headers ?? {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (reply.ok) return EXPORT_OK;
    const status = reply.status;
    const error = new Error(`${failureCode}: ${status}`);
    const retryAfter = retryAfterMs(reply);
    const result: ExportResult = {
      ok: false,
      retryable: isRetryableStatus(status),
      error,
      status,
      ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
    };
    reportAsyncFailure(options, error);
    return result;
  } catch (cause) {
    const error = timedOut
      ? new Error(`${failureCode}: TIMEOUT`, { cause })
      : asError(cause);
    const result: ExportResult = { ok: false, retryable: true, error };
    reportAsyncFailure(options, error);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** OTLP/HTTP JSON logs exporter：真实 POST 到 endpoint，并返回明确投递结果。 */
export function createOtlpHttpExporter(options: OtlpWireOptions): AsyncOtlpExporter {
  const endpoint = new URL(options.endpoint).toString();
  const serviceName = options.serviceName ?? "zeta-agent";
  const clock = nanoClock();
  return {
    async export(message) {
      const body = {
        resourceLogs: [
          {
            ...otlpResource(serviceName),
            scopeLogs: [
              {
                scope: { name: "zeta-agent" },
                logRecords: [
                  {
                    timeUnixNano: clock(),
                    severityNumber: message.level === "error" ? 17 : message.level === "warn" ? 13 : 9,
                    severityText: message.level.toUpperCase(),
                    body: { stringValue: message.message },
                    attributes: [
                      { key: "fiber.uid", value: { stringValue: message.fiberUid } },
                      { key: "run.id", value: { stringValue: message.runId } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      return postOtlp(endpoint, body, options, "OTLP_EXPORT_FAILED");
    },
  };
}

/** OTLP/HTTP JSON traces exporter：真实 POST 到 endpoint，并返回明确投递结果。 */
export function createOtlpSpanExporter(options: OtlpWireOptions): AsyncSpanExporter {
  const endpoint = new URL(options.endpoint).toString();
  const serviceName = options.serviceName ?? "zeta-agent";
  return {
    async export(spans) {
      if (spans.length === 0) return EXPORT_OK;
      const body = {
        resourceSpans: [
          {
            ...otlpResource(serviceName),
            scopeSpans: [
              {
                scope: { name: "zeta-agent" },
                spans: spans.map((span) => ({
                  traceId: span.traceId,
                  spanId: span.spanId,
                  ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
                  name: span.name,
                  startTimeUnixNano: span.startTimeUnixNano,
                  endTimeUnixNano: span.endTimeUnixNano,
                  attributes: Object.entries(span.attributes ?? {}).map(([key, value]) => ({
                    key,
                    value: { stringValue: value },
                  })),
                })),
              },
            ],
          },
        ],
      };
      return postOtlp(endpoint, body, options, "OTLP_SPAN_EXPORT_FAILED");
    },
  };
}
