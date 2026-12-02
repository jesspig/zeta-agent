import type { Principal } from "@zeta-agent/capabilities";

export type ResearchMode = "live" | "replay";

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
