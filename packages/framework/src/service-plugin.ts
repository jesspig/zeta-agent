/**
 * 可观测性服务插件（T-26 / IF-17，observability.md §8）。
 *
 * 装配契约：defineServicePlugin 生成一个 ServicePlugin——声明三个 coeffect key
 * （TraceKey/MetricsKey/LogKey）与 noop 默认实现；install(api) 挂 effect 元树
 * → span 的观测桥与脱敏规则；返回 install() 逆操作逐项撤销。
 *
 * 默认禁用（opt-in）：未显式 install 时不接管任何全局状态、不产生 span/日志开销；
 * diagnose 报告其启用状态——回滚按 opt-in 保持，不默认放行。
 */
import { defineKey } from "./context";
import type { CoeffectKey, Disposer } from "@zeta-agent/cordis";

// ---------------------------------------------------------------------------
// 三个 coeffect key（供插件/宿主按 key 读取观测能力）
// ---------------------------------------------------------------------------

/** 追踪：effect 元树 → span（run/fiber 归因）。 */
export interface TraceService {
  readonly traceId: string;
  span(name: string, parentId?: string): { readonly spanId: string; readonly parentId: string | undefined; readonly name: string };
}

/** 指标：轻量增量计数（SLO/metric 投影面）。 */
export interface MetricsService {
  increment(name: string, value?: number): void;
  snapshot(): Readonly<Record<string, number>>;
}

/** 日志：结构化输出（fiber/run 归因，默认脱敏）。 */
export interface LogService {
  emit(level: "error" | "warn" | "info" | "debug", message: string, meta?: Readonly<Record<string, unknown>>): void;
}

export const TraceKey: CoeffectKey<TraceService> = defineKey<TraceService>("@zeta-agent/observability", "trace");
export const MetricsKey: CoeffectKey<MetricsService> = defineKey<MetricsService>("@zeta-agent/observability", "metrics");
export const LogKey: CoeffectKey<LogService> = defineKey<LogService>("@zeta-agent/observability", "log");

// ---------------------------------------------------------------------------
// noop 默认实现（默认禁用：不产生副作用，调用安全）
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// ServicePlugin 契约与 defineServicePlugin
// ---------------------------------------------------------------------------

/** 观测 install API：宿主提供 effect 观测注册与脱敏规则注册能力。 */
export interface ObservabilityInstallApi {
  onEffect(handler: (meta: unknown) => void): Disposer;
  addRedactor(rule: { readonly match: RegExp | string; readonly replace: string }): Disposer;
  /** 导出（otlp/file）：接 pipeline/spool/exporter；未启用时返回 noop disposer。 */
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
  /** 是否已安装（默认 false）——诊断如实报告，不默认放行。 */
  readonly installed: boolean;
  /** 显式安装；返回幂等逆（逐项撤销 effect/redactor/export，按 LIFO）。 */
  install(api: ObservabilityInstallApi): Disposer;
}

export interface defineServicePluginOptions {
  /** 默认脱敏规则（可注入；缺省为通用凭据族规则）。 */
  readonly redactors?: readonly { readonly match: RegExp | string; readonly replace: string }[];
  /** effect → span 投影（由宿主注入；缺省不注册观测桥，仅登记规则）。 */
  readonly spanFromEffect?: (meta: unknown) => void;
}

const DEFAULT_REDACTORS: readonly { readonly match: RegExp | string; readonly replace: string }[] = Object.freeze([
  { match: /(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi, replace: "$1=<redacted>" },
]);

/**
 * 定义观测服务插件：默认禁用、显式 opt-in 安装；三个 key 与 noop 默认实现就绪。
 * 导出 opt-in：仅当宿主显式调用 export 才接 pipeline/spool/exporter。
 */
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
      // export 由宿主显式调用（api.export）；此处只登记其逆入口，未调用时不启用。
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
