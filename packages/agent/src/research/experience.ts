import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { atomicWriteFileSync } from "@zeta-agent/security";
import { realmForSpace, type Principal } from "@zeta-agent/capabilities";
import type { ResearchMode } from "./frozen";

export interface ExperienceEntry {
  readonly id: string;
  readonly candidate: string;
  readonly kind: string;
  readonly code: string;
  readonly scores: Readonly<Record<string, number>>;
  /** 原始 trace 全文（不做 prompt 截断/有损摘要）。 */
  readonly traces: readonly string[];
  /** 任务步序：earlier-only 检索只取 step 严格小于当前步的条目。 */
  readonly step?: number;
  /** 原始 trace 的 sha256（按 \0 连接）；提供时必须逐字匹配。 */
  readonly traceDigest?: string;
  readonly [key: string]: unknown;
}

export type ExperienceQuery = {
  readonly candidate?: string;
  readonly kind?: string;
  readonly regex?: string;
};

export interface ExperienceDiff {
  readonly a: string;
  readonly b: string;
  readonly scoreDelta: Readonly<Record<string, number>>;
  readonly codeChanged: boolean;
}

export type ExperienceOp = {
  readonly kind: "put";
  readonly entry: ExperienceEntry;
};

export interface ExperienceStore {
  put(entry: ExperienceEntry): void;
  /** T-36 显式 revision 更新路径（同 id put 会拒绝，必须显式调用本方法）。 */
  putRevision(entry: ExperienceEntry): void;
  get(id: string): ExperienceEntry | undefined;
  all(): readonly ExperienceEntry[];
  query(criteria: ExperienceQuery): readonly ExperienceEntry[];
  frontier(metric: string): readonly ExperienceEntry[];
  diff(a: string, b: string): ExperienceDiff;
  snapshot(): string;
  restore(snapshot: string): void;
}

/** 可注入的 evidence 存储适配器；默认内存实现保留，研究 seam 不进默认装配。 */
export interface ExperiencePersistence {
  load(): readonly ExperienceEntry[] | undefined;
  save(entries: readonly ExperienceEntry[]): void;
}

export interface ExperienceStoreOptions {
  readonly persistence?: ExperiencePersistence;
}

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

function assertEntry(entry: ExperienceEntry): void {
  if (entry === null || typeof entry !== "object") throw new Error("INVALID_ENTRY");
  if (typeof entry.id !== "string" || entry.id.length === 0) throw new Error("INVALID_ENTRY_ID");
  assertNoLeakage(entry);
  assertNoGraderVerdicts(entryEvidence(entry));
  assertRawTraceIntegrity(entry);
}

/** realm 是 symbol，标准结构化克隆无法复制；按结构复制并保留 symbol 引用。 */
function cloneExperienceValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneExperienceValue) as T;
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      copy[key] = cloneExperienceValue(child);
    }
    return copy as T;
  }
  return value;
}

function stableStringify(value: unknown): string {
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

export function createInMemoryExperiencePersistence(): ExperiencePersistence {
  let stored: readonly ExperienceEntry[] | undefined;
  return {
    load: () => stored,
    save: (entries) => {
      stored = cloneExperienceValue(entries) as ExperienceEntry[];
    },
  };
}

/** 文件适配器：code/scores/traces 等 evidence 字段完整 JSON 落盘，不持有有损摘要。 */
export function createFileExperiencePersistence(filePath: string): ExperiencePersistence {
  if (typeof filePath !== "string" || filePath.length === 0) throw new Error("INVALID_EXPERIENCE_PATH");
  const manifestPath = join(dirname(filePath), ".manifest.json");
  return {
    load() {
      if (!existsSync(filePath)) return undefined;
      let parsed: ExperienceEntry[];
      try {
        parsed = JSON.parse(readFileSync(filePath, "utf8")) as ExperienceEntry[];
      } catch (error) {
        // 崩溃窗口破损：manifest 摘要不匹配/JSON 损坏 → 显式抛错（不静默当空库）。
        throw new Error("EXPERIENCE_CORRUPT: " + (error instanceof Error ? error.message : String(error)));
      }
      if (!Array.isArray(parsed)) throw new Error("EXPERIENCE_CORRUPT: 非数组");
      // 内容寻址校验：manifest 存在时必须逐字匹配当前文件摘要（防历史候选被改写）。
      if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { digest?: string };
        const current = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
        if (typeof manifest.digest === "string" && manifest.digest !== current) {
          throw new Error("EXPERIENCE_MANIFEST_MISMATCH: 证据文件已被改写");
        }
      }
      return parsed;
    },
    save(entries) {
      // atomicWriteFileSync：临时文件 + rename，崩溃不留半截文件。
      const content = JSON.stringify(entries);
      atomicWriteFileSync(filePath, content);
      atomicWriteFileSync(
        manifestPath,
        JSON.stringify({ digest: createHash("sha256").update(content).digest("hex"), count: entries.length })
      );
    },
  };
}

export function createExperienceStore(options: ExperienceStoreOptions = {}): ExperienceStore {
  const persistence = options.persistence ?? createInMemoryExperiencePersistence();
  const entries = new Map<string, ExperienceEntry>();
  const restored = persistence.load();
  if (restored !== undefined) {
    for (const item of restored) {
      assertEntry(item);
      entries.set(item.id, cloneExperienceValue(item) as ExperienceEntry);
    }
  }
  const persist = (): void => {
    persistence.save([...entries.values()]);
  };

  function requireEntry(id: string): ExperienceEntry {
    const found = entries.get(id);
    if (found === undefined) throw new Error(`EXPERIENCE_NOT_FOUND: ${id}`);
    return found;
  }

  return {
    put(entry) {
      assertEntry(entry);
      if (entries.has(entry.id)) {
        throw new Error("EXPERIENCE_ID_CONFLICT: 同 id 不可覆盖（用 putRevision 显式更新）: " + entry.id);
      }
      entries.set(entry.id, cloneExperienceValue(entry) as ExperienceEntry);
      persist();
    },
    putRevision(entry) {
      // 显式 revision 更新路径：调用方必须明确意图，不静默覆盖。
      assertEntry(entry);
      if (!entries.has(entry.id)) throw new Error("EXPERIENCE_NOT_FOUND: " + entry.id);
      entries.set(entry.id, cloneExperienceValue(entry) as ExperienceEntry);
      persist();
    },
    get(id) {
      return entries.get(id);
    },
    all() {
      return Object.freeze([...entries.values()]);
    },
    query(criteria) {
      let matcher: RegExp | undefined;
      if (criteria.regex !== undefined) {
        try {
          matcher = new RegExp(criteria.regex);
        } catch {
          throw new Error(`INVALID_REGEX: ${criteria.regex}`);
        }
      }
      return Object.freeze(
        [...entries.values()].filter((item) => {
          if (criteria.candidate !== undefined && item.candidate !== criteria.candidate) return false;
          if (criteria.kind !== undefined && item.kind !== criteria.kind) return false;
          return matcher === undefined || matcher.test(item.code);
        })
      );
    },
    frontier(metric) {
      let best: number | undefined;
      for (const item of entries.values()) {
        const value = item.scores[metric];
        if (typeof value === "number" && Number.isFinite(value)) {
          best = best === undefined || value > best ? value : best;
        }
      }
      if (best === undefined) return Object.freeze([]);
      return Object.freeze(
        [...entries.values()].filter((item) => item.scores[metric] === best)
      );
    },
    diff(a, b) {
      const left = requireEntry(a);
      const right = requireEntry(b);
      const keys = new Set([...Object.keys(left.scores), ...Object.keys(right.scores)]);
      const scoreDelta: Record<string, number> = {};
      for (const key of keys) {
        scoreDelta[key] = (right.scores[key] ?? 0) - (left.scores[key] ?? 0);
      }
      return Object.freeze({
        a,
        b,
        scoreDelta: Object.freeze(scoreDelta),
        codeChanged: left.code !== right.code,
      });
    },
    snapshot() {
      const ordered = [...entries.values()].sort((left, right) => left.id.localeCompare(right.id));
      return stableStringify(ordered);
    },
    restore(snapshot) {
      const parsed: unknown = JSON.parse(snapshot);
      if (!Array.isArray(parsed)) throw new Error("INVALID_SNAPSHOT");
      entries.clear();
      for (const item of parsed) {
        const candidate = item as ExperienceEntry;
        assertEntry(candidate);
        entries.set(candidate.id, candidate);
      }
      persist();
    },
  };
}

export function replayExperience(ops: readonly ExperienceOp[]): ExperienceStore {
  const store = createExperienceStore();
  for (const op of ops) {
    if (op.kind !== "put") throw new Error(`UNKNOWN_EXPERIENCE_OP: ${op.kind}`);
    store.put(op.entry);
  }
  return store;
}

export interface ExperienceScope {
  readonly tenant: string;
  readonly domain: string;
  readonly mode: ResearchMode;
  readonly realm: symbol;
}

export interface ExperienceScopeInput {
  readonly tenant: string;
  readonly domain: string;
  readonly mode: ResearchMode;
  readonly principal?: Principal;
}

/** T-13 realm 绑定：scope 只属于一个 tenant/domain/mode，principal 不得跨 space。 */
export function createExperienceScope(input: ExperienceScopeInput): ExperienceScope {
  if (input === null || typeof input !== "object") throw new Error("INVALID_EXPERIENCE_SCOPE");
  for (const field of ["tenant", "domain"] as const) {
    if (typeof input[field] !== "string" || input[field].length === 0) {
      throw new Error(`INVALID_EXPERIENCE_SCOPE: ${field}`);
    }
  }
  if (input.mode !== "live" && input.mode !== "replay") {
    throw new Error("INVALID_EXPERIENCE_SCOPE: mode");
  }
  const realm = input.principal?.realm ?? realmForSpace(input.tenant);
  if (
    input.principal !== undefined &&
    (input.principal.spaceId !== input.tenant || realm !== realmForSpace(input.tenant))
  ) {
    throw new Error("EXPERIENCE_SCOPE_MISMATCH: principal realm");
  }
  return Object.freeze({ tenant: input.tenant, domain: input.domain, mode: input.mode, realm });
}

function inScope(entry: ExperienceEntry, scope: ExperienceScope): boolean {
  return (
    entry.tenant === scope.tenant &&
    entry.domain === scope.domain &&
    entry.mode === scope.mode &&
    entry.realm === scope.realm
  );
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child, seen);
  return Object.freeze(value);
}

export interface ExperienceQueryWithTransfer extends ExperienceQuery {
  readonly transferable?: boolean;
  /** earlier-only：只取 step 严格小于该值的历史条目；缺省不按时间过滤。 */
  readonly before?: number;
}

export interface ScopedExperienceLibrary {
  readonly scope: ExperienceScope;
  put(entry: ExperienceEntry): void;
  get(id: string): ExperienceEntry | undefined;
  all(): readonly ExperienceEntry[];
  query(criteria: ExperienceQueryWithTransfer): readonly ExperienceEntry[];
  frontier(metric: string): readonly ExperienceEntry[];
  diff(a: string, b: string): ExperienceDiff;
  snapshot(): string;
}

/** SE-H10：只读更早任务的经验，cue/lesson/evidence 齐全才可迁移。 */
export function hasTransferableExperience(entry: ExperienceEntry): boolean {
  return (
    typeof entry.cue === "string" && entry.cue.length > 0 &&
    typeof entry.lesson === "string" && entry.lesson.length > 0 &&
    typeof entry.evidence === "string" && entry.evidence.length > 0
  );
}

/**
 * 不可变 ExperienceLibrary：条目深冻结、同 id 不可覆写；
 * 每个 domain/mode/tenant 只看到自己的条目，检索覆盖全部历史而非最近一步。
 */
export function createExperienceLibrary(
  store: ExperienceStore,
  scope: ExperienceScope
): ScopedExperienceLibrary {
  if (scope === null || typeof scope !== "object" || typeof scope.realm !== "symbol") {
    throw new Error("INVALID_EXPERIENCE_SCOPE");
  }
  const scopedEntries = (): readonly ExperienceEntry[] =>
    store.all().filter((entry) => inScope(entry, scope));

  return {
    scope,
    put(entry) {
      if (!inScope(entry, scope)) throw new Error("EXPERIENCE_SCOPE_MISMATCH");
      if (store.get(entry.id) !== undefined) throw new Error(`EXPERIENCE_IMMUTABLE: ${entry.id}`);
      store.put(cloneExperienceValue(entry) as ExperienceEntry);
      deepFreeze(store.get(entry.id));
    },
    get(id) {
      const found = store.get(id);
      return found !== undefined && inScope(found, scope) ? deepFreeze(found) : undefined;
    },
    all() {
      return Object.freeze(scopedEntries().map((entry) => deepFreeze(entry)));
    },
    query(criteria) {
      const transferable = criteria.transferable;
      const base = store.query({ candidate: criteria.candidate, kind: criteria.kind, regex: criteria.regex });
      return Object.freeze(
        base
          .filter((entry) => {
            if (!inScope(entry, scope)) return false;
            if (transferable === true && !hasTransferableExperience(entry)) return false;
            if (criteria.before !== undefined) {
              if (typeof entry.step !== "number" || !Number.isFinite(entry.step)) return false;
              if (entry.step >= criteria.before) return false;
            }
            return true;
          })
          .map((entry) => deepFreeze(entry))
      );
    },
    frontier(metric) {
      let best: number | undefined;
      for (const entry of scopedEntries()) {
        const value = entry.scores[metric];
        if (typeof value === "number" && Number.isFinite(value)) {
          best = best === undefined || value > best ? value : best;
        }
      }
      if (best === undefined) return Object.freeze([]);
      return Object.freeze(
        scopedEntries().filter((entry) => entry.scores[metric] === best).map((entry) => deepFreeze(entry))
      );
    },
    diff(a, b) {
      const left = store.get(a);
      const right = store.get(b);
      if (left === undefined || right === undefined || !inScope(left, scope) || !inScope(right, scope)) {
        throw new Error("EXPERIENCE_NOT_FOUND");
      }
      return store.diff(a, b);
    },
    snapshot() {
      const ordered = [...scopedEntries()].sort((left, right) => left.id.localeCompare(right.id));
      return stableStringify(ordered);
    },
  };
}

/** 非马尔可夫检索：按任意历史条件取回，可限定 earlier-only 与仅可迁移条目。 */
export function retrieveExperience(
  library: ScopedExperienceLibrary,
  criteria: ExperienceQueryWithTransfer
): readonly ExperienceEntry[] {
  return library.query(criteria);
}
