import { createContext } from "@zeta-agent/framework";
import {
  type ExportResult,
  createEffectBridge,
  createFileTelemetrySpool,
  createLogger,
  createOtlpSpanExporter,
  createSpanCollector,
  createTelemetryPipeline,
} from "@zeta-agent/observability";
import type { OtlpSpan } from "@zeta-agent/observability";
import { createDnsGate } from "@zeta-agent/security";
import type { AgentContext } from "./context";
import { defaultLoggerOptions } from "./plugin-review";

export function setupTelemetry(ctx: AgentContext): void {
  const { options } = ctx;
  const logger = createLogger(options.observability ?? defaultLoggerOptions());
  const effectBridge = options.effectBridge ?? createEffectBridge();
  ctx.observabilityService = undefined;
  const fiberLogger = logger.forFiber("agent");
  const observedContext =
    options.observabilitySpans === true
      ? createContext({ uid: `agent:${logger.runId}`, observer: effectBridge })
      : undefined;
  const otlpWireOptions = (endpoint: string) => ({
    endpoint,
    egress: ctx.egressPolicy,
    ...(ctx.egressResolver === undefined ? {} : { dns: createDnsGate(ctx.egressPolicy, ctx.egressResolver) }),
    ...(ctx.egressTransport === undefined ? {} : { transport: ctx.egressTransport }),
    ...(ctx.egressRequirePinnedAddress ? { requirePinnedAddress: true } : {}),
  });
  const spanExporter =
    options.spanExporter ??
    (options.otlpTracesEndpoint === undefined
      ? undefined
      : createOtlpSpanExporter(otlpWireOptions(options.otlpTracesEndpoint)));
  const spanSpool = options.telemetrySpoolPath === undefined
    ? undefined
    : createFileTelemetrySpool<OtlpSpan>({ path: options.telemetrySpoolPath });
  const spanPipeline = spanExporter === undefined
    ? undefined
    : createTelemetryPipeline<OtlpSpan>({
        exporter: {
          async export(spans) {
            const exported: unknown = spanExporter.export(spans);
            const result: unknown = await Promise.resolve(exported);
            if (
              typeof result === "object" && result !== null && "ok" in result &&
              typeof (result as { readonly ok?: unknown }).ok === "boolean"
            ) {
              return result as ExportResult;
            }
            return { ok: true };
          },
        },
        maxQueueSize: options.telemetryQueueSize ?? 2_048,
        maxBatchSize: options.telemetryBatchSize ?? 512,
        maxAttempts: options.telemetryMaxAttempts ?? 4,
        ...(spanSpool === undefined ? {} : { spool: spanSpool }),
        onFailure: (failure) => fiberLogger.warn(`telemetry ${failure.reason}: ${failure.error.message}`),
      });
  if (spanPipeline !== undefined) {
    void spanPipeline.start().catch((error: unknown) => {
      fiberLogger.warn(`telemetry recovery failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  const spanCollector =
    observedContext === undefined
      ? undefined
      : createSpanCollector({
          bridge: effectBridge,
          ...(spanExporter === undefined ? {} : { exporter: spanExporter }),
          ...(spanPipeline === undefined ? {} : { pipeline: spanPipeline }),
          onExportFailure: (error) => fiberLogger.warn(`span export failed: ${error.message}`),
        });

  ctx.stream.subscribe((event) => {
    const content = "message" in event ? String(event.message.content) : event.type;
    fiberLogger.info(`${event.type} ${content}`);
  });
  ctx.logger = logger;
  ctx.effectBridge = effectBridge;
  ctx.fiberLogger = fiberLogger;
  ctx.observedContext = observedContext;
  ctx.spanExporter = spanExporter;
  ctx.spanSpool = spanSpool;
  ctx.spanPipeline = spanPipeline;
  ctx.spanCollector = spanCollector;
}
