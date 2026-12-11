import type { CoeffectKey, Disposer, Effect } from "@zeta-agent/framework";

import { createTrackedDisposer } from "../disposer";
import type { CoreContextLike } from "../types";

export function createCoreContext(
  base?:
    | CoreContextLike
    | { get<T>(key: CoeffectKey<T>): T; effect(callback: (ctx: CoreContextLike) => Effect, label?: string): Disposer }
    | undefined
): CoreContextLike & { dispose: () => void } {
  const values = new Map<symbol, unknown>();
  const reversals: (() => void)[] = [];
  return {
    get(key) {
      if (base !== undefined) {
        try {
          return base.get(key);
        } catch (error) {
          if (values.has(key.symbol)) return values.get(key.symbol) as never;
          throw error;
        }
      }
      if (values.has(key.symbol)) return values.get(key.symbol) as never;
      throw new Error(`CORE_CONTEXT_KEY_MISSING: ${String(key.namespace)}/${String(key.name)}`);
    },
    effect(callback, label) {
      if (base !== undefined) return base.effect(callback, label);
      callback(undefined as never);
      return () => {};
    },
    use(component) {
      const reversal = component.apply();
      const wrapped = () => {
        if (typeof reversal === "function") reversal();
      };
      reversals.push(wrapped);
      return createTrackedDisposer(reversals, wrapped, wrapped);
    },
    set(key, value) {
      values.set(key.symbol, value);
    },
    onDispose(fn) {
      const wrapped = () => fn();
      reversals.push(wrapped);
      return createTrackedDisposer(reversals, wrapped, wrapped);
    },
    dispose() {
      for (const reversal of [...reversals].reverse()) reversal();
      reversals.length = 0;
    },
  };
}
