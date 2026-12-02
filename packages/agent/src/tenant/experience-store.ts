import type {
  ExperienceEntry,
  ExperienceOp,
  ExperienceStore,
  ExperienceStoreOptions,
} from "./experience-types";
import { assertEntry, stableStringify } from "./experience-integrity";
import { cloneExperienceValue, createInMemoryExperiencePersistence } from "./experience-persistence";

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
