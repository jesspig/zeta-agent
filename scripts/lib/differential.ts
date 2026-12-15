import { normalizeStdout } from "./golden-corpus";

interface RunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  readonly spawnError?: string;
}

type PairStatus = "equal" | "different";

type PairCategory =
  | "exit-code"
  | "frame-lines"
  | "frame-content"
  | "stderr-only"
  | "timeout"
  | "spawn-error";

interface PairComparison {
  readonly id: string;
  readonly status: PairStatus;
  readonly categories: readonly PairCategory[];
  readonly detail: string;
}

interface ReportMeta {
  readonly mode: string;
  readonly aLabel: string;
  readonly bLabel: string;
  readonly corpusVersion: number;
}

interface DifferentialReport extends ReportMeta {
  readonly total: number;
  readonly equal: number;
  readonly failed: number;
  readonly byCategory: Readonly<Record<string, number>>;
  readonly entries: readonly PairComparison[];
}

const DURATION_KEYS = new Set([
  "duration",
  "durationMs",
  "duration_ms",
  "elapsed",
  "elapsedMs",
  "elapsed_ms",
  "elapsedTimeMs",
  "latencyMs",
  "latency_ms",
  "runtimeMs",
  "runtime_ms",
  "timeMs",
  "time_ms",
  "tookMs",
]);

function stripDurationKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripDurationKeys(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (DURATION_KEYS.has(key)) continue;
      out[key] = stripDurationKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function normalizeFrameLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return line;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== "object") return line;
    return JSON.stringify(stripDurationKeys(parsed));
  } catch {
    return line;
  }
}

function normalizeFrame(stdout: string): string[] {
  return normalizeStdout(stdout).map((line) => normalizeFrameLine(line));
}

export function comparePair(vectorId: string, a: RunResult, b: RunResult): PairComparison {
  const categories: PairCategory[] = [];
  const details: string[] = [];

  if (a.timedOut === true || b.timedOut === true) {
    categories.push("timeout");
    details.push(`超时: a=${a.timedOut === true} b=${b.timedOut === true}`);
  }
  if (a.spawnError !== undefined || b.spawnError !== undefined) {
    categories.push("spawn-error");
    details.push(`spawn 错误: a=${a.spawnError ?? ""} b=${b.spawnError ?? ""}`);
  }
  if (a.exitCode !== b.exitCode) {
    categories.push("exit-code");
    details.push(`退出码不同: a=${a.exitCode} b=${b.exitCode}`);
  }

  const aLines = normalizeFrame(a.stdout);
  const bLines = normalizeFrame(b.stdout);
  if (aLines.length !== bLines.length) {
    categories.push("frame-lines");
    details.push(`stdout 行数不同: a=${aLines.length} b=${bLines.length}`);
  } else {
    for (let i = 0; i < aLines.length; i += 1) {
      if (aLines[i] !== bLines[i]) {
        categories.push("frame-content");
        details.push(`stdout 内容不同: 首异行 ${i + 1}`);
        break;
      }
    }
  }

  const stderrDiffers = a.stderr !== b.stderr;
  if (stderrDiffers && categories.length === 0) {
    categories.push("stderr-only");
    details.push("仅 stderr 不同（不计失败）");
  } else if (stderrDiffers) {
    details.push("stderr 亦不同");
  }

  const failed = categories.some((c) => c !== "stderr-only");
  return {
    id: vectorId,
    status: failed ? "different" : "equal",
    categories,
    detail: details.length > 0 ? details.join("; ") : "语义帧一致",
  };
}

export function buildReport(meta: ReportMeta, entries: readonly PairComparison[]): DifferentialReport {
  const byCategory: Record<string, number> = {};
  let equal = 0;
  for (const entry of entries) {
    if (entry.status === "equal") equal += 1;
    for (const category of entry.categories) {
      byCategory[category] = (byCategory[category] ?? 0) + 1;
    }
  }
  return {
    mode: meta.mode,
    aLabel: meta.aLabel,
    bLabel: meta.bLabel,
    corpusVersion: meta.corpusVersion,
    total: entries.length,
    equal,
    failed: entries.length - equal,
    byCategory,
    entries: [...entries],
  };
}
