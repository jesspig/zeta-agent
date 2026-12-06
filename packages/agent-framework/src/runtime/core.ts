import type { Disposer } from "@zeta-agent/framework";

import type { CoreContextLike } from "../types";

import type { CoeffectKey, Effect } from "@zeta-agent/framework";

/**
 * core context 适配器（T-24 步骤 2）：注入的 base（旧形状 {get, effect}）优先代理，
 * use/set/onDispose 为 core 提供的实现——set 写本地值（get 在 base 未命中时回落），
 * use/onDispose 的逆操作按 LIFO 撤销（dispose 逆序执行）。
 */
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
      // 无 base 时没有 framework Effect 运行时：同步执行回调并返回空逆（如实不假装有 fiber 语义）。
      callback(undefined as never);
      return () => {};
    },
    use(component) {
      const reversal = component.apply();
      const wrapped = () => {
        if (typeof reversal === "function") reversal();
      };
      reversals.push(wrapped);
      let armed = true;
      // 全仓 Disposer 惯例：调用即撤销（先移出 LIFO 栈，再执行逆操作；dispose() 只撤销剩余项）。
      return () => {
        if (!armed) return;
        armed = false;
        const index = reversals.indexOf(wrapped);
        if (index >= 0) reversals.splice(index, 1);
        wrapped();
      };
    },
    set(key, value) {
      values.set(key.symbol, value);
    },
    onDispose(fn) {
      const wrapped = () => fn();
      reversals.push(wrapped);
      let armed = true;
      return () => {
        if (!armed) return;
        armed = false;
        const index = reversals.indexOf(wrapped);
        if (index >= 0) reversals.splice(index, 1);
        wrapped();
      };
    },
    dispose() {
      for (const reversal of [...reversals].reverse()) reversal();
      reversals.length = 0;
    },
  };
}
