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

/** 观测装配：默认无 span；opt-in 后才创建 effect observer、pipeline 与 spool。 */
export function setupTelemetry(ctx: AgentContext): void {
  const { options } = ctx;
  const logger = createLogger(options.observability ?? defaultLoggerOptions());
  const effectBridge = options.effectBridge ?? createEffectBridge();
  // T-26：观测服务插件默认禁用（noop 实现就绪）；显式 export 才接真实 sink。
  ctx.observabilityService = undefined;
  const fiberLogger = logger.forFiber("agent");
  // per-agent observer：仅在显式启用时构造真实 framework context，effect 树经 bridge 转 span。
  // 默认不注入，保持 useContext() 的基线语义不变。
  const observedContext =
    options.observabilitySpans === true
      ? createContext({ uid: `agent:${logger.runId}`, observer: effectBridge })
      : undefined;
  const otlpWireOptions = (endpoint: string) => ({
    endpoint,
    egress: ctx.egressPolicy,
    ...(ctx.egressResolver === undefined ? {} : { dns: createDnsGate(ctx.egressPolicy, ctx.egressResolver) }),
    ...(ctx.egressEnforcers.length === 0 ? {} : { enforcers: ctx.egressEnforcers }),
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
