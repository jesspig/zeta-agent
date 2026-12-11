import type { Disposer } from "../types";

export interface StagedInstallable {
  readonly name: string;
  install(): Disposer;
}

export interface StageMeta {
  readonly name?: string;
  readonly realm?: symbol;
  readonly order?: number;
  readonly replaceable?: boolean;
  readonly required?: boolean;
  readonly source?: string;
  readonly digest?: string;
  readonly capabilities?: readonly string[];
  readonly trusted?: boolean;
}

export interface StagedEntry<T extends StagedInstallable> {
  readonly item: T;
  readonly meta: StageMeta;
  readonly name: string;
  readonly generation: number;
  readonly order: number;
  readonly realm: symbol | undefined;
  readonly replaceable: boolean;
  readonly required: boolean;
  readonly source: string | undefined;
  readonly digest: string | undefined;
  readonly capabilities: readonly string[];
  readonly trusted: boolean;
}

export interface StageInput<T extends StagedInstallable> {
  readonly item: T;
  readonly meta?: StageMeta;
}

export interface PluginInstallRecord<T extends StagedInstallable> {
  readonly entry: StagedEntry<T>;
  readonly dispose: Disposer;
}

export interface ValidationIssue<T extends StagedInstallable> {
  readonly entry: StagedEntry<T>;
  readonly reason: string;
}

export type ValidateRule<T extends StagedInstallable> = (entry: StagedEntry<T>) => string | undefined;

export interface CommitHandlers<T extends StagedInstallable> {
  readonly install?: (entry: StagedEntry<T>) => Disposer;
  readonly apply: (entry: StagedEntry<T>, record: PluginInstallRecord<T>) => void;
  readonly unapply?: (entry: StagedEntry<T>, record: PluginInstallRecord<T>) => void;
}

export interface CommitResult<T extends StagedInstallable> {
  readonly installed: readonly PluginInstallRecord<T>[];
  readonly rolledBack: readonly PluginInstallRecord<T>[];
  readonly stale: readonly StagedEntry<T>[];
  readonly error?: unknown;
  readonly generation: number;
}

export interface PluginTransaction<T extends StagedInstallable> {
  stage(inputs: readonly StageInput<T>[]): readonly StagedEntry<T>[];
  readonly staged: readonly StagedEntry<T>[];
  validate(rules?: readonly ValidateRule<T>[]): readonly ValidationIssue<T>[];
  commit(handlers: CommitHandlers<T>): CommitResult<T>;
  discard(): void;
  readonly generation: number;
}

export interface PluginTransactionOptions {
  readonly generation?: () => number;
}

function defaultRules<T extends StagedInstallable>(): readonly ValidateRule<T>[] {
  return [
    (entry) =>
      typeof entry.name === "string" && entry.name.length > 0 ? undefined : "NAME_REQUIRED",
    (entry) => (typeof entry.item.install === "function" ? undefined : "INSTALL_REQUIRED"),
  ];
}

export function createPluginTransaction<T extends StagedInstallable>(
  options: PluginTransactionOptions = {}
): PluginTransaction<T> {
  const nextGeneration = options.generation ?? (() => 0);
  let staged: StagedEntry<T>[] = [];

  function toEntry(input: StageInput<T>, generation: number): StagedEntry<T> {
    const meta = input.meta ?? {};
    return {
      item: input.item,
      meta,
      name: meta.name ?? input.item.name,
      generation,
      order: meta.order ?? 100,
      realm: meta.realm,
      replaceable: meta.replaceable ?? true,
      required: meta.required ?? false,
      source: meta.source,
      digest: meta.digest,
      capabilities: meta.capabilities ?? [],
      trusted: meta.trusted ?? false,
    };
  }

  return {
    stage(inputs) {
      const generation = nextGeneration();
      const entries = inputs.map((input) => toEntry(input, generation));
      staged.push(...entries);
      return entries;
    },
    get staged() {
      return [...staged];
    },
    validate(rules = defaultRules<T>()) {
      const issues: ValidationIssue<T>[] = [];
      for (const entry of staged) {
        for (const rule of rules) {
          const reason = rule(entry);
          if (reason !== undefined) issues.push({ entry, reason });
        }
      }
      return issues;
    },
    commit(handlers) {
      const generation = nextGeneration();
      const fresh = staged
        .filter((entry) => entry.generation === generation)
        .slice()
        .sort((left, right) => left.order - right.order);
      const stale = staged.filter((entry) => entry.generation !== generation);
      staged = [];

      const installed: PluginInstallRecord<T>[] = [];
      const rollback = (error: unknown): CommitResult<T> => {
        const rolledBack: PluginInstallRecord<T>[] = [];
        for (const record of [...installed].reverse()) {
          handlers.unapply?.(record.entry, record);
          record.dispose();
          rolledBack.push(record);
        }
        return { installed: [], rolledBack, stale, error, generation };
      };

      for (const entry of fresh) {
        try {
          const dispose = handlers.install?.(entry) ?? entry.item.install();
          const record: PluginInstallRecord<T> = { entry, dispose };
          installed.push(record);
          handlers.apply(entry, record);
        } catch (error) {
          return rollback(error);
        }
      }
      return { installed, rolledBack: [], stale, generation };
    },
    discard() {
      staged = [];
    },
    get generation() {
      return nextGeneration();
    },
  };
}

export function identityDisposer<K, V>(map: Map<K, V>, key: K, value: V): Disposer {
  let armed = true;
  return () => {
    if (!armed) return;
    armed = false;
    if (map.get(key) === value) map.delete(key);
  };
}
