import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";


export interface SloErrorRecord {
  readonly code: string;
  readonly affectStability: boolean;
  readonly ts: number;
}

export interface SloMetrics {
  record(code: string, affectStability: boolean): void;
  errorRate(): number;
  snapshot(): { readonly total: number; readonly stabilityErrors: number; readonly errorRate: number };
}

export function createSloMetrics(): SloMetrics {
  const records: SloErrorRecord[] = [];
  return {
    record(code, affectStability) {
      records.push({ code, affectStability, ts: Date.now() });
    },
    errorRate() {
      if (records.length === 0) return 0;
      return records.filter((record) => record.affectStability).length / records.length;
    },
    snapshot() {
      const stabilityErrors = records.filter((record) => record.affectStability).length;
      return {
        total: records.length,
        stabilityErrors,
        errorRate: records.length === 0 ? 0 : stabilityErrors / records.length,
      };
    },
  };
}


export type LatencyKind = "effect.dispatch" | "hook.compile" | "reload" | "tool.duration" | "eventloop";

export interface LatencyMetrics {
  observe(kind: LatencyKind, durationMs: number): void;
  p99(kind: LatencyKind): number;
  snapshot(): Readonly<Record<string, { readonly count: number; readonly p99: number }>>;
}

export function percentile99(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.99 * sorted.length) - 1)]!;
}

export function createLatencyMetrics(): LatencyMetrics {
  const samples = new Map<LatencyKind, number[]>();
  return {
    observe(kind, durationMs) {
      if (!Number.isFinite(durationMs) || durationMs < 0) return;
      const bucket = samples.get(kind) ?? [];
      bucket.push(durationMs);
      samples.set(kind, bucket);
    },
    p99(kind) {
      return percentile99(samples.get(kind) ?? []);
    },
    snapshot() {
      const out: Record<string, { readonly count: number; readonly p99: number }> = {};
      for (const [kind, values] of samples) out[kind] = { count: values.length, p99: percentile99(values) };
      return Object.freeze(out);
    },
  };
}


export interface ContextCostMetrics {
  observe(liveTokens: number, peakTokens: number, compactionCount: number): void;
  snapshot(): {
    readonly liveContextTokens: number;
    readonly peakContextTokens: number;
    readonly compactionCount: number;
    readonly estimatedOptimizedCost: number;
    readonly model: string;
  };
}

export const COST_MODEL = Object.freeze({
  compressionRate: 0.2,
  pricePerMillion: Object.freeze({ opus: 25, gpt: 20 }),
  model: "linear-interpolation arXiv:2611.05306 Appendix B (r=0.20, Opus $25/M, GPT $20/M)；估算模型，非实测账单",
});

export function createContextCostMetrics(): ContextCostMetrics {
  let live = 0;
  let peak = 0;
  let compactions = 0;
  return {
    observe(liveTokens, peakTokens, compactionCount) {
      live = Math.max(0, Math.floor(liveTokens));
      peak = Math.max(peak, Math.floor(peakTokens));
      compactions = Math.max(0, Math.floor(compactionCount));
    },
    snapshot() {
      const saved = (peak - live * (1 - COST_MODEL.compressionRate)) / 1_000_000 * COST_MODEL.pricePerMillion.opus;
      return Object.freeze({
        liveContextTokens: live,
        peakContextTokens: peak,
        compactionCount: compactions,
        estimatedOptimizedCost: Math.max(0, Number(saved.toFixed(4))),
        model: COST_MODEL.model,
      });
    },
  };
}


export type RuntimeLevel = "low" | "medium" | "high";

export function runtimeStatus(eventLoopDelayMs: number): RuntimeLevel {
  if (eventLoopDelayMs >= 100) return "high";
  if (eventLoopDelayMs >= 20) return "medium";
  return "low";
}

export function createTimeToFirstDraw(now: () => number = () => performance.now()) {
  const start = now();
  let firstDraw: number | undefined;
  return {
    markDraw(): void {
      firstDraw ??= now() - start;
    },
    value(): number | undefined {
      return firstDraw;
    },
  };
}

export interface DumpSnapshot {
  readonly session?: unknown;
  readonly events?: readonly unknown[];
  readonly mcp?: unknown;
  readonly plugins?: readonly unknown[];
  readonly theme?: unknown;
  readonly hud: {
    readonly latency: Readonly<Record<string, { readonly count: number; readonly p99: number }>>;
    readonly cost: ReturnType<ContextCostMetrics["snapshot"]>;
    readonly slo: ReturnType<SloMetrics["snapshot"]>;
    readonly status: RuntimeLevel;
  };
}

export function dumpSnapshot(snapshot: DumpSnapshot): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-dump-"));
  const path = join(dir, "dump.json");
  writeFileSync(path, JSON.stringify(snapshot, null, 2), { encoding: "utf8", mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

export interface DevToolsPanel {
  readonly id: string;
  readonly title: string;
  set(key: string, value: string): void;
  entries(): Readonly<Record<string, string>>;
}

export function createDevToolsRegistry() {
  const panels = new Map<string, DevToolsPanel>();
  return {
    register(id: string, title: string): DevToolsPanel {
      const existing = panels.get(id);
      if (existing !== undefined) return existing;
      const values: Record<string, string> = {};
      const panel: DevToolsPanel = {
        id,
        title,
        set(key, value) {
          values[key] = value;
        },
        entries: () => Object.freeze({ ...values }),
      };
      panels.set(id, panel);
      return panel;
    },
    get(id: string): DevToolsPanel | undefined {
      return panels.get(id);
    },
  };
}
