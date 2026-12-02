import type { TelemetryPipeline } from "./pipeline";
import type { EffectBridge } from "./effect-bridge";
import { spansFromEffectMeta } from "./effect-bridge";
import { asError, hexId, isExportResult, isPromiseLike, nanoClock } from "./otlp";
import type { OtlpSpan, SpanExporter } from "./otlp";

/** 把真实 effect 元树映射成带 trace/span id 的 OTLP span，并旁路导出。 */
export function createSpanCollector(options: {
  readonly bridge: EffectBridge;
  readonly exporter?: SpanExporter;
  readonly failingExporter?: SpanExporter;
  readonly pipeline?: TelemetryPipeline<OtlpSpan>;
  readonly maxRecordedSpans?: number;
  readonly maxPendingBatches?: number;
  readonly onExportFailure?: (error: Error) => void;
}): {
  readonly spans: () => readonly OtlpSpan[];
  readonly flush: () => Promise<void>;
  readonly dispose: () => void;
} {
  const maxRecordedSpans = options.maxRecordedSpans ?? 10_000;
  if (!Number.isSafeInteger(maxRecordedSpans) || maxRecordedSpans <= 0) {
    throw new RangeError("maxRecordedSpans must be a positive safe integer");
  }
  const maxPendingBatches = options.maxPendingBatches ?? 64;
  if (!Number.isSafeInteger(maxPendingBatches) || maxPendingBatches <= 0) {
    throw new RangeError("maxPendingBatches must be a positive safe integer");
  }
  const recorded: OtlpSpan[] = [];
  const pendingExports = new Set<Promise<void>>();
  const clock = nanoClock();
  const traceId = hexId(16);
  let enqueueTail = Promise.resolve();
  let pendingBatches = 0;
  const reportFailure = (error: unknown): void => {
    try {
      options.onExportFailure?.(asError(error));
    } catch {
      // span 导出失败不能反向影响 effect 生命周期。
    }
  };
  const remember = (record: OtlpSpan): void => {
    recorded.push(record);
    const overflow = recorded.length - maxRecordedSpans;
    if (overflow > 0) recorded.splice(0, overflow);
  };
  const stop = options.bridge.onEffect((meta) => {
    const spanIds = new Map<string, string>();
    const batch: OtlpSpan[] = [];
    for (const span of spansFromEffectMeta(meta)) {
      const spanId = hexId(8);
      spanIds.set(span.spanId, spanId);
      const parentSpanId = span.parentId === null ? undefined : spanIds.get(span.parentId);
      const record: OtlpSpan = Object.freeze({
        traceId,
        spanId,
        ...(parentSpanId === undefined ? {} : { parentSpanId }),
        name: span.name,
        startTimeUnixNano: clock(),
        endTimeUnixNano: clock(),
        attributes: Object.freeze({ "effect.label": span.name }),
      });
      remember(record);
      batch.push(record);
    }
    if (pendingBatches >= maxPendingBatches) {
      reportFailure(new Error("TELEMETRY_SPAN_EXPORT_QUEUE_FULL"));
      return;
    }
    const pipeline = options.pipeline;
    if (pipeline !== undefined) {
      pendingBatches += 1;
      enqueueTail = enqueueTail.then(async () => {
        for (const record of batch) {
          if (await pipeline.enqueue(record)) continue;
          reportFailure(new Error("TELEMETRY_PIPELINE_REJECTED"));
        }
      }).catch(reportFailure).finally(() => {
        pendingBatches -= 1;
      });
      return;
    }
    const exporter = options.failingExporter ?? options.exporter;
    if (exporter !== undefined) {
      try {
        const exported: unknown = exporter.export(batch);
        if (isPromiseLike<unknown>(exported)) {
          pendingBatches += 1;
          const pending = Promise.resolve(exported).then(
            (result) => {
              if (isExportResult(result) && !result.ok) reportFailure(result.error);
            },
            (error: unknown) => reportFailure(error),
          ).finally(() => {
            pendingBatches -= 1;
          });
          pendingExports.add(pending);
          void pending.finally(() => pendingExports.delete(pending));
        } else if (isExportResult(exported) && !exported.ok) {
          reportFailure(exported.error);
        }
      } catch (error) {
        reportFailure(error);
      }
    }
  });
  return {
    spans: () => Object.freeze([...recorded]),
    async flush() {
      await enqueueTail;
      if (options.pipeline !== undefined) await options.pipeline.flush();
      await Promise.allSettled([...pendingExports]);
    },
    dispose: stop,
  };
}
