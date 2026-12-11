import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AgentMessage, CompactionLineage, SemanticRecap } from "@zeta-agent/agent-framework";
import { splitJsonlLines } from "./jsonl-parse";

export type JsonlEntry =
  | {
      readonly id: string;
      readonly parentId: string | null;
      readonly kind: "message";
      readonly message: AgentMessage;
    }
  | {
      readonly id: string;
      readonly parentId: string | null;
      readonly kind: "recap";
      readonly recap: SemanticRecap;
      readonly uris: readonly string[];
      readonly lineage: CompactionLineage;
    };

export function serializeJsonl(entries: readonly JsonlEntry[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + (entries.length > 0 ? "\n" : "");
}

export interface SessionTree {
  append(message: AgentMessage): JsonlEntry;
  fork(fromId: string): string;
  clone(entries: readonly JsonlEntry[]): SessionTree;
  compact(recap: SemanticRecap, uris: readonly string[]): JsonlEntry;
  summarizeBranch(recap: SemanticRecap): JsonlEntry;
  entries(): readonly JsonlEntry[];
  leaf(): string | undefined;
  activeBranch(): readonly JsonlEntry[];
  lineage(): readonly CompactionLineage[];
}

export interface SessionTreeOptions {
  readonly path: string;
  readonly threshold?: number;
  readonly preTokenCount?: number;
}

function makeId(): string {
  return `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createSessionTree(options: SessionTreeOptions): SessionTree {
  let entries: JsonlEntry[] = existsSync(options.path)
    ? splitJsonlLines(readFileSync(options.path, "utf8")).map((line) => JSON.parse(line) as JsonlEntry)
    : [];
  let leafId: string | undefined = entries.at(-1)?.id;
  const lineages: CompactionLineage[] = entries
    .filter((entry): entry is Extract<JsonlEntry, { kind: "recap" }> => entry.kind === "recap")
    .map((entry) => entry.lineage);

  function persist(entry: JsonlEntry): void {
    if (!existsSync(options.path)) writeFileSync(options.path, "");
    appendFileSync(options.path, serializeJsonl([entry]));
  }

  function appendEntry(entry: JsonlEntry): JsonlEntry {
    persist(entry);
    entries = [...entries, entry];
    leafId = entry.id;
    return entry;
  }

  function makeLineage(recap: SemanticRecap, uris: readonly string[]): CompactionLineage {
    return {
      threshold: options.threshold ?? 0,
      recap,
      uris: [...uris],
      preTokenCount: options.preTokenCount ?? 0,
    };
  }

  const tree: SessionTree = {
    append(message) {
      return appendEntry({
        id: makeId(),
        parentId: leafId ?? null,
        kind: "message",
        message,
      });
    },
    fork(fromId) {
      const branchMarker = appendEntry({
        id: makeId(),
        parentId: fromId,
        kind: "recap",
        recap: createEmptyRecap(),
        uris: [],
        lineage: makeLineage(createEmptyRecap(), []),
      });
      return branchMarker.id;
    },
    clone(sourceEntries) {
      const idMap = new Map<string, string>();
      for (const entry of sourceEntries) idMap.set(entry.id, makeId());
      const clonedEntries: JsonlEntry[] = sourceEntries.map((entry) => {
        const parentId = entry.parentId === null ? null : idMap.get(entry.parentId) ?? null;
        const base = { id: idMap.get(entry.id) ?? makeId(), parentId } as Record<string, unknown>;
        if (entry.kind === "message") {
          return { ...base, kind: "message", message: entry.message } as unknown as JsonlEntry;
        }
        return {
          ...base,
          kind: "recap",
          recap: entry.recap,
          uris: entry.uris,
          lineage: entry.lineage,
        } as unknown as JsonlEntry;
      });
      const clonePath = `${options.path}.clone`;
      writeFileSync(clonePath, serializeJsonl(clonedEntries));
      return createSessionTree({ ...options, path: clonePath });
    },
    compact(recap, uris) {
      const lineage = makeLineage(recap, uris);
      const entry = appendEntry({
        id: makeId(),
        parentId: leafId ?? null,
        kind: "recap",
        recap,
        uris: [...uris],
        lineage,
      });
      lineages.push(lineage);
      return entry;
    },
    summarizeBranch(recap) {
      return tree.compact(recap, []);
    },
    entries() {
      return [...entries];
    },
    leaf() {
      return leafId;
    },
    activeBranch() {
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      const branch: JsonlEntry[] = [];
      let cursor = leafId;
      const seen = new Set<string>();
      while (cursor !== undefined && !seen.has(cursor)) {
        seen.add(cursor);
        const entry = byId.get(cursor);
        if (entry === undefined) break;
        branch.push(entry);
        cursor = entry.parentId ?? undefined;
      }
      return branch.reverse();
    },
    lineage() {
      return [...lineages];
    },
  };
  return tree;
}

function createEmptyRecap(): SemanticRecap {
  return {
    objective: "",
    establishedFacts: [],
    appliedChanges: [],
    verification: [],
    deadEnds: [],
    remainingPlan: [],
  };
}
