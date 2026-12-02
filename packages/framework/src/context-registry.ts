import type { Disposer } from "./types";
import type { Registry, RegistryOptions } from "./context-types";

const registryWatchers = new WeakMap<Registry<any, any>, Set<(registry: any) => void>>();
const registryComparators = new WeakMap<Registry<any, any>, ((left: any, right: any) => number) | undefined>();

function notifyWatchers<C, V>(registry: Registry<C, V>): void {
  for (const watcher of [...(registryWatchers.get(registry) ?? [])]) {
    try {
      watcher(registry);
    } catch (error) {
      (registry.errors as unknown[]).push(error);
    }
  }
}

export function defineRegistry<C, V>(name: string, options: RegistryOptions<C, V>): Registry<C, V> {
  const errors: unknown[] = [];
  const registry: Registry<C, V> = {
    name,
    version: options.version,
    realm: options.realm,
    contributions: [],
    compose: options.compose,
    fallback: options.fallback as V,
    errors,
    watch(listener) {
      const watchers = registryWatchers.get(registry) ?? new Set();
      watchers.add(listener);
      registryWatchers.set(registry, watchers);
      return () => {
        watchers.delete(listener);
      };
    },
  };
  registryComparators.set(registry, options.compare);
  return registry;
}

/** 贡献值返回逆；重复 dispose 只生效一次；增删都通知 watcher 且隔离其异常。 */
export function contribute<C, V>(registry: Registry<C, V>, value: C): Disposer {
  const compare = registryComparators.get(registry);
  const index = compare
    ? registry.contributions.findIndex((item) => compare(item, value) > 0)
    : -1;
  if (index >= 0) registry.contributions.splice(index, 0, value);
  else registry.contributions.push(value);
  notifyWatchers(registry);
  let armed = true;
  return () => {
    if (!armed) return;
    armed = false;
    const current = registry.contributions.indexOf(value);
    if (current >= 0) registry.contributions.splice(current, 1);
    notifyWatchers(registry);
  };
}

export function resolveRegistry<C, V>(registry: Registry<C, V>): V {
  try {
    return registry.compose([...registry.contributions]);
  } catch (error) {
    (registry.errors as unknown[]).push(error);
    return registry.fallback;
  }
}
