import { AsyncLocalStorage } from "node:async_hooks";
import type { HmrQueue, HmrState, HmrUnit, SnapshotBackup, UnitSnapshot } from "./hmr-types";

/** 在任何 build/evaluate 前捕获旧状态引用；失败时按 unit 部分恢复。 */
export function snapshotAndBackup(
  units: readonly HmrUnit[],
  states: Map<string, HmrState>
): { snapshot: ReadonlyMap<string, UnitSnapshot>; backup: SnapshotBackup } {
  const snapshot = new Map<string, UnitSnapshot>();
  for (const unit of units) {
    const state = states.get(unit.id);
    snapshot.set(unit.id, { id: unit.id, state, revision: (state?.revision ?? 0) + 1 });
  }
  return {
    snapshot,
    backup: {
      restore(ids) {
        for (const id of ids) {
          const captured = snapshot.get(id);
          if (captured === undefined) continue;
          if (captured.state === undefined) states.delete(id);
          else states.set(id, captured.state);
        }
      },
    },
  };
}



export function createHmrQueue(): HmrQueue {
  const inTransaction = new AsyncLocalStorage<boolean>();
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(fn: () => T | Promise<T>) {
      if (inTransaction.getStore() === true) return Promise.reject(new Error("HMR_NESTED"));
      const execute = (): Promise<T> => inTransaction.run(true, async () => await fn());
      const result = tail.then(execute, execute);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
    async ready() {
      await tail;
    },
  };
}

const sharedQueue = createHmrQueue();

/** 兼容独立工具入口的全局队列；controller 自身使用实例队列。 */
export function runExclusive<T>(fn: () => T | Promise<T>): Promise<T> {
  return sharedQueue.run(fn);
}
