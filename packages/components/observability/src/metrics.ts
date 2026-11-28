/**
 * SLO / metric / Debug HUD（T-30 / IF-20，observability.md §4/§6）。
 *
 * - SLOError：affectStability=true 的错误码喂 SLO 错误率（coze code.WithAffectStability
 *   的既有消费缺口）；错误率 = affectStability 错误数 / 总错误数。
 * - 四类延迟：effect dispatch / hook chain compile / reload / tool duration，
 *   采样后计算 p99（不进 Σ，旁路观测）。
 * - 上下文成本旁路 metric：liveContextTokens/peakContextTokens/compactionCount/
 *   estimatedOptimizedCost——成本按线性插值估算模型（r=0.20, Opus $25/M, GPT $20/M），
 *   明确标注为估算而非实测账单；不 ctx.set 进 Σ。
 * - Debug HUD：runtimeStatus 阈值（delay≥100 high / ≥20 medium）、TimeToFirstDraw、
 *   dump() 快照到 0600 临时文件、DevTools.register 注册表。
 */
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// SLO 错误率
// ---------------------------------------------------------------------------

export interface SloErrorRecord {
  readonly code: string;
  readonly affectStability: boolean;
  readonly ts: number;
}

export interface SloMetrics {
  record(code: string, affectStability: boolean): void;
  /** 错误率 = affectStability 错误数 / 总错误数（无错误时 0）。 */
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

// ---------------------------------------------------------------------------
// 四类延迟 + p99
// ---------------------------------------------------------------------------

export type LatencyKind = "effect.dispatch" | "hook.compile" | "reload" | "tool.duration" | "eventloop";

export interface LatencyMetrics {
  observe(kind: LatencyKind, durationMs: number): void;
  p99(kind: LatencyKind): number;
  snapshot(): Readonly<Record<string, { readonly count: number; readonly p99: number }>>;
}

/** p99：排序后取 ceil(0.99*n)-1 位；空样本 0。 */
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

// ---------------------------------------------------------------------------
// 上下文成本旁路 metric（估算模型，不进 Σ）
// ---------------------------------------------------------------------------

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

/** 定价（美元 / 百万 token）：Opus $25、GPT $20；压缩率 r=0.20（arXiv:2611.05306 App.B）。 */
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
      // 估算：未压缩成本 - 压缩后成本（按 opus 价）；明确标注估算非账单。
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

// ---------------------------------------------------------------------------
// Debug HUD / 诊断
// ---------------------------------------------------------------------------

export type RuntimeLevel = "low" | "medium" | "high";

/** runtimeStatus 阈值：delay≥100ms high、≥20ms medium（opencode devtools-bar）。 */
export function runtimeStatus(eventLoopDelayMs: number): RuntimeLevel {
  if (eventLoopDelayMs >= 100) return "high";
  if (eventLoopDelayMs >= 20) return "medium";
  return "low";
}

/** TimeToFirstDraw：首次绘制耗时计时器（单调，不依赖 Date.now 精度）。 */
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

/**
 * dump()：导出快照到 0600 临时文件（权限最小化，避免敏感快照被其他用户读取）。
 * 返回路径供审计；路径在临时目录（读者仅创建者）。
 */
export function dumpSnapshot(snapshot: DumpSnapshot): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-dump-"));
  const path = join(dir, "dump.json");
  writeFileSync(path, JSON.stringify(snapshot, null, 2), { encoding: "utf8", mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

/** DevTools.register：简易注册表（id/title + key/value），供 HUD 面板消费。 */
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
