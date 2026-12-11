import type { Principal } from "@zeta-agent/capabilities";

type ResearchMode = "live" | "replay";

export interface ExperienceEntry {
  readonly id: string;
  readonly candidate: string;
  readonly kind: string;
  readonly code: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly traces: readonly string[];
  readonly step?: number;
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
  putRevision(entry: ExperienceEntry): void;
  get(id: string): ExperienceEntry | undefined;
  all(): readonly ExperienceEntry[];
  query(criteria: ExperienceQuery): readonly ExperienceEntry[];
  frontier(metric: string): readonly ExperienceEntry[];
  diff(a: string, b: string): ExperienceDiff;
  snapshot(): string;
  restore(snapshot: string): void;
}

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
