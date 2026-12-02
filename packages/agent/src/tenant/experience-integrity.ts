import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { ExperienceEntry } from "./experience-types";

const LEAKAGE_KEYS = new Set([
  "verdict",
  "rubric",
  "graderscore",
  "groundtruth",
  "istest",
  "testcase",
  "hiddentest",
  "expected",
  "expectedoutput",
]);

function assertNoLeakage(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoLeakage(item);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (LEAKAGE_KEYS.has(key.toLowerCase())) {
      throw new Error(`LEAKAGE_TRIPWIRE: ${key}`);
    }
    assertNoLeakage(child);
  }
}

/** 语义级 tripwire 的 marker：只针对判分产物，不拦合法 fitness 分数。 */
export const GRADER_VERDICT_MARKERS: readonly string[] = Object.freeze([
  "verdict",
  "rubric",
  "graderScore",
  "grader score",
  "groundTruth",
  "expectedOutput",
  "testPassRate",
  "pass_rate",
  "passed_count",
  "test_pass_rate",
  "judgeFinding",
  "judge finding",
  "deterministicEvalSummary",
  "deterministic_eval_summary",
  "deterministic_eval_result",
  "testResult",
  "testResultSummary",
  "testPassRate",
  "heldOutAnswer",
]);

const MARKER_SCAN_SUFFIXES = new Set([
  "",
  ".md",
  ".txt",
  ".json",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml",
  ".html",
  ".htm",
  ".log",
  ".py",
  ".ts",
  ".js",
  ".sh",
  ".xml",
  ".ini",
  ".toml",
  ".patch",
  ".diff",
]);

/** 文件名 + 正文双扫；命中正文给出偏移与上下文，便于定位注入读路径。 */
export function assertNoGraderVerdicts(
  tree: Readonly<Record<string, unknown>>,
  markers: readonly string[] = GRADER_VERDICT_MARKERS
): true {
  if (tree === null || typeof tree !== "object" || Array.isArray(tree)) {
    throw new Error("INVALID_EVIDENCE_TREE");
  }
  for (const rel of Object.keys(tree).sort()) {
    const loweredRel = rel.toLowerCase();
    for (const marker of markers) {
      const lowered = marker.toLowerCase();
      if (loweredRel.includes(lowered)) {
        throw new Error(`LEAKAGE_TRIPWIRE: ${rel} matched ${marker} in NAME`);
      }
    }
    if (!MARKER_SCAN_SUFFIXES.has(extname(rel).toLowerCase())) continue;
    const body = tree[rel];
    const text = typeof body === "string" ? body : stableStringify(body);
    const loweredBody = text.toLowerCase();
    for (const marker of markers) {
      const lowered = marker.toLowerCase();
      const at = loweredBody.indexOf(lowered);
      if (at < 0) continue;
      const context = text.slice(Math.max(0, at - 60), at + 120);
      throw new Error(
        `LEAKAGE_TRIPWIRE: ${rel} contains ${marker} at offset ${at} (${JSON.stringify(context)})`
      );
    }
  }
  return true;
}

function entryEvidence(entry: ExperienceEntry): Record<string, unknown> {
  const tree: Record<string, unknown> = { [`${entry.id}.json`]: entry };
  for (const [key, value] of Object.entries(entry)) {
    if (typeof value === "string") tree[`${entry.id}/${key}.txt`] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      tree[`${entry.id}/${key}.txt`] = value.join("\n");
    }
  }
  return tree;
}

/** 原始 trace 全文摘要：按 \0 连接后 sha256，任何截断/改写都会改变摘要。 */
export function rawTraceDigest(traces: readonly string[]): string {
  if (!Array.isArray(traces) || traces.some((item) => typeof item !== "string")) {
    throw new Error("INVALID_RAW_TRACE");
  }
  return createHash("sha256").update(traces.join("\0")).digest("hex");
}

/** 拒绝以省略号/占位符代替完整 trace 的入库记录。 */
export function assertRawTraceIntegrity(entry: ExperienceEntry): true {
  if (
    !Array.isArray(entry.traces) ||
    entry.traces.length === 0 ||
    entry.traces.some((item) => typeof item !== "string" || item.length === 0)
  ) {
    throw new Error("RAW_TRACE_INVALID");
  }
  for (const trace of entry.traces) {
    if (/\.\.\.|…|\[truncated\]|\[redacted\]/i.test(trace)) {
      throw new Error("RAW_TRACE_TRUNCATED");
    }
  }
  if (entry.traceDigest !== undefined && entry.traceDigest !== rawTraceDigest(entry.traces)) {
    throw new Error("RAW_TRACE_DIGEST_MISMATCH");
  }
  return true;
}

export function assertEntry(entry: ExperienceEntry): void {
  if (entry === null || typeof entry !== "object") throw new Error("INVALID_ENTRY");
  if (typeof entry.id !== "string" || entry.id.length === 0) throw new Error("INVALID_ENTRY_ID");
  assertNoLeakage(entry);
  assertNoGraderVerdicts(entryEvidence(entry));
  assertRawTraceIntegrity(entry);
}

export function stableStringify(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}
