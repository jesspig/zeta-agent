import { realmForSpace } from "@zeta-agent/capabilities";
import type { ExperienceEntry, ExperienceQueryWithTransfer, ExperienceScope, ExperienceScopeInput, ExperienceStore, ScopedExperienceLibrary } from "./experience-types";
import { stableStringify } from "./experience-integrity";
import { cloneExperienceValue } from "./experience-persistence";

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

export function inScope(entry: ExperienceEntry, scope: ExperienceScope): boolean {
  return (
    entry.tenant === scope.tenant &&
    entry.domain === scope.domain &&
    entry.mode === scope.mode &&
    entry.realm === scope.realm
  );
}

export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child, seen);
  return Object.freeze(value);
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
