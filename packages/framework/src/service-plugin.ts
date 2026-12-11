import { defineKey } from "./context";
import type { CoeffectKey, Disposer } from "@zeta-agent/cordis";


export interface TraceService {
  readonly traceId: string;
  span(name: string, parentId?: string): { readonly spanId: string; readonly parentId: string | undefined; readonly name: string };
}

export interface MetricsService {
  increment(name: string, value?: number): void;
  snapshot(): Readonly<Record<string, number>>;
}

export interface LogService {
  emit(level: "error" | "warn" | "info" | "debug", message: string, meta?: Readonly<Record<string, unknown>>): void;
}

export const TraceKey: CoeffectKey<TraceService> = defineKey<TraceService>("@zeta-agent/observability", "trace");
export const MetricsKey: CoeffectKey<MetricsService> = defineKey<MetricsService>("@zeta-agent/observability", "metrics");
export const LogKey: CoeffectKey<LogService> = defineKey<LogService>("@zeta-agent/observability", "log");


export function createNoopTrace(): TraceService {
  return {
    traceId: "noop",
    span(name, parentId) {
      return { spanId: "noop", parentId, name };
    },
  };
}

export function createNoopMetrics(): MetricsService {
  return {
    increment() {},
    snapshot: () => Object.freeze({}),
  };
}

export function createNoopLog(): LogService {
  return {
    emit() {},
  };
}


export interface ObservabilityInstallApi {
  onEffect(handler: (meta: unknown) => void): Disposer;
  addRedactor(rule: { readonly match: RegExp | string; readonly replace: string }): Disposer;
  export(options: ExportOptions): Disposer;
}

export interface ExportOptions {
  readonly format: "otlp" | "file";
  readonly endpoint?: string;
  readonly redact?: boolean;
}

export interface ServicePluginDefinition {
  readonly name: "observability";
  readonly keys: readonly CoeffectKey<unknown>[];
  readonly default: {
    readonly trace: TraceService;
    readonly metrics: MetricsService;
    readonly log: LogService;
  };
  install(api: ObservabilityInstallApi): Disposer;
}

export interface ServicePlugin extends ServicePluginDefinition {
  readonly installed: boolean;
  install(api: ObservabilityInstallApi): Disposer;
}

export interface defineServicePluginOptions {
  readonly redactors?: readonly { readonly match: RegExp | string; readonly replace: string }[];
  readonly spanFromEffect?: (meta: unknown) => void;
}

const DEFAULT_REDACTORS: readonly { readonly match: RegExp | string; readonly replace: string }[] = Object.freeze([
  { match: /(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi, replace: "$1=<redacted>" },
]);

export function defineServicePlugin(options: defineServicePluginOptions = {}): ServicePlugin {
  const redactors = options.redactors ?? DEFAULT_REDACTORS;
  let installed = false;
  const definition: ServicePluginDefinition = {
    name: "observability",
    keys: [TraceKey, MetricsKey, LogKey] as readonly CoeffectKey<unknown>[],
    default: {
      trace: createNoopTrace(),
      metrics: createNoopMetrics(),
      log: createNoopLog(),
    },
    install(api) {
      if (installed) return () => {};
      installed = true;
      const reversals: Disposer[] = [];
      if (options.spanFromEffect !== undefined) {
        reversals.push(api.onEffect(options.spanFromEffect));
      }
      for (const rule of redactors) reversals.push(api.addRedactor(rule));
      let armed = true;
      return () => {
        if (!armed) return;
        armed = false;
        for (const reversal of [...reversals].reverse()) reversal();
        installed = false;
      };
    },
  };
  return Object.freeze({
    ...definition,
    get installed() {
      return installed;
    },
  });
}
