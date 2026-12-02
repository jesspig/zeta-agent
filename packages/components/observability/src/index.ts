import type { Disposer } from "@zeta-agent/cordis";
import { isExportResult, isPromiseLike } from "./otlp";

export type { EffectMeta, EffectObserver } from "@zeta-agent/cordis";
export type { EffectBridge } from "./effect-bridge";
export { createEffectBridge, setActiveEffectBridge, getActiveEffectBridge, spansFromEffectMeta } from "./effect-bridge";
export type { OtlpWireOptions, OtlpSpan, SpanExporter, AsyncSpanExporter } from "./otlp";
export { createOtlpHttpExporter, createOtlpSpanExporter } from "./otlp";
export { createSpanCollector } from "./span-collector";

export type LogLevel = "error" | "warn" | "info" | "debug";

export interface LogMessage {
  readonly fiberUid: string;
  readonly runId: string;
  readonly level: LogLevel;
  readonly message: string;
}

export interface RedactRule {
  readonly match: RegExp | string;
  readonly replace: string;
}

export type LogSink = (message: LogMessage) => void;

export interface FiberLogger {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

export interface Logger {
  readonly runId: string;
  forFiber(fiberUid: string): FiberLogger;
  addRedactor(rule: RedactRule): Disposer;
}

export interface LoggerOptions {
  readonly runId: string;
  readonly sink: LogSink;
  readonly redactors?: readonly RedactRule[];
}

export interface Span {
  readonly spanId: string;
  readonly parentId: string | null;
  readonly name: string;
}

export type ExportResult =
  | { readonly ok: true }
  | {
    readonly ok: false;
    readonly retryable: boolean;
    readonly error: Error;
    readonly status?: number;
    readonly retryAfterMs?: number;
  };

export interface OtlpExporter {
  export(message: LogMessage): void;
}

export interface AsyncOtlpExporter extends OtlpExporter {
  export(message: LogMessage): Promise<ExportResult>;
}

export interface FileSink {
  write(message: LogMessage): void;
}

export interface SinkOptions {
  readonly endpoint: string;
  /** 真实 OTLP exporter 异步返回 ExportResult；同步 void/ExportResult seam 保持兼容。 */
  readonly exporter: OtlpExporter;
  readonly file: FileSink;
}

export interface SinkResolution {
  readonly mode: "otlp" | "file";
  readonly sink: LogSink;
}

export function redact(message: string, rules: readonly RedactRule[]): string {
  let result = message;
  for (const rule of rules) {
    if (typeof rule.match === "string") {
      result = result.split(rule.match).join(rule.replace);
      continue;
    }
    const flags = rule.match.flags.includes("g") ? rule.match.flags : `${rule.match.flags}g`;
    result = result.replace(new RegExp(rule.match.source, flags), rule.replace);
  }
  return result;
}

export function createLogger(options: LoggerOptions): Logger {
  const rules: RedactRule[] = [...(options.redactors ?? [])];

  const emit = (fiberUid: string, level: LogLevel, message: string): void => {
    options.sink({
      fiberUid,
      runId: options.runId,
      level,
      message: redact(message, rules),
    });
  };

  return {
    runId: options.runId,
    forFiber(fiberUid: string): FiberLogger {
      return {
        error: (message) => emit(fiberUid, "error", message),
        warn: (message) => emit(fiberUid, "warn", message),
        info: (message) => emit(fiberUid, "info", message),
        debug: (message) => emit(fiberUid, "debug", message),
      };
    },
    addRedactor(rule: RedactRule): Disposer {
      rules.push(rule);
      return () => {
        const index = rules.indexOf(rule);
        if (index >= 0) rules.splice(index, 1);
      };
    },
  };
}

export function resolveLogSink(options: SinkOptions): SinkResolution {
  let reachable = false;
  try {
    new URL(options.endpoint);
    reachable = true;
  } catch {
    reachable = false;
  }

  if (!reachable) {
    return { mode: "file", sink: (message) => options.file.write(message) };
  }

  return {
    mode: "otlp",
    sink: (message) => {
      const fallback = (): void => {
        try {
          options.file.write(message);
        } catch {
          // file 旁路失败同样不能改变日志主流程。
        }
      };
      try {
        const exported: unknown = options.exporter.export(message);
        if (isPromiseLike<unknown>(exported)) {
          void Promise.resolve(exported).then(
            (result) => {
              if (isExportResult(result) && !result.ok) fallback();
            },
            () => fallback(),
          );
        } else if (isExportResult(exported) && !exported.ok) {
          fallback();
        }
      } catch {
        fallback();
      }
    },
  };
}

export * from "./pipeline";
export * from "./structured-log";
export * from "./redactor-plugin";
export * from "./context-propagation";
export * from "./metrics";
export * from "./spool";
