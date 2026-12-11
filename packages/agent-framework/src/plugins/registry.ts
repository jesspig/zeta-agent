import { identityDisposer, type Disposer } from "@zeta-agent/framework";

export const REQUIRED_ROOTS: readonly string[] = Object.freeze([
  "loader",
  "hmr",
  "fiber-core",
  "capability-gate",
]);

export const DEFAULT_PLUGIN_REALM: symbol = Symbol.for("zeta:plugins:realm:default");

export interface PluginSlot<T> {
  readonly name: string;
  readonly value: T;
  readonly realm: symbol;
  readonly order: number;
  readonly replaceable: boolean;
  readonly required: boolean;
  readonly source: string | undefined;
  readonly seq: number;
  readonly token: object;
}

export interface PluginSlotInput<T> {
  readonly name: string;
  readonly value: T;
  readonly realm?: symbol;
  readonly order?: number;
  readonly replaceable?: boolean;
  readonly required?: boolean;
  readonly source?: string;
}

export interface PluginRegistry<T> {
  register(input: PluginSlotInput<T>): Disposer;
  resolve(name: string, realm?: symbol): T | undefined;
  snapshot(realm?: symbol): readonly PluginSlot<T>[];
  readonly generation: number;
}

export interface PluginRegistryOptions {
  readonly defaultRealm?: symbol;
  readonly requiredNames?: readonly string[];
}

export function createPluginRegistry<T>(options: PluginRegistryOptions = {}): PluginRegistry<T> {
  const defaultRealm = options.defaultRealm ?? DEFAULT_PLUGIN_REALM;
  const requiredNames = new Set(options.requiredNames ?? REQUIRED_ROOTS);
  const realms = new Map<symbol, Map<string, PluginSlot<T>>>();
  let sequence = 0;
  let generation = 0;

  function bucket(realm: symbol): Map<string, PluginSlot<T>> {
    let entries = realms.get(realm);
    if (entries === undefined) {
      entries = new Map<string, PluginSlot<T>>();
      realms.set(realm, entries);
    }
    return entries;
  }

  return {
    register(input) {
      const realm = input.realm ?? defaultRealm;
      const required = input.required === true || requiredNames.has(input.name);
      const entries = bucket(realm);
      const existing = entries.get(input.name);
      if (requiredNames.has(input.name) && input.source !== "builtin" && input.required !== true) {
        throw new Error(`REQUIRED_ROOT_REPLACED: ${input.name}`);
      }
      if (existing !== undefined && (existing.required || required)) {
        throw new Error(`REQUIRED_ROOT_REPLACED: ${input.name}`);
      }
      if (existing !== undefined && !existing.replaceable) {
        throw new Error(`REPLACE_REJECTED: ${input.name}`);
      }
      const slot: PluginSlot<T> = {
        name: input.name,
        value: input.value,
        realm,
        order: input.order ?? 100,
        replaceable: input.replaceable ?? true,
        required,
        source: input.source,
        seq: sequence++,
        token: {},
      };
      generation += 1;
      entries.set(input.name, slot);
      return identityDisposer(entries, input.name, slot);
    },
    resolve(name, realm) {
      return (realms.get(realm ?? defaultRealm)?.get(name))?.value;
    },
    snapshot(realm) {
      const slots = realm === undefined
        ? [...realms.values()].flatMap((entries) => [...entries.values()])
        : [...(realms.get(realm)?.values() ?? [])];
      return slots.slice().sort((left, right) => left.order - right.order || left.seq - right.seq);
    },
    get generation() {
      return generation;
    },
  };
}
