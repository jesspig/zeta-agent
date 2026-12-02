import { describe, expect, test } from "bun:test";
import type { CoeffectKey } from "./types";
import type { Context } from "./index";
import {
  CONTEXT_DISPOSED,
  contribute,
  createContext,
  createView,
  defineComponent,
  defineKey,
  defineRegistry,
  notify,
  on,
  resolveRegistry,
  use,
  VERSION_MISMATCH,
  type Disposer,
} from "./index";

describe("T-04 registry/contribution 契约", () => {
  test("排序、watchable、fallback、异常隔离与版本/realm 语义", () => {
    const realm = Symbol("registry-realm");
    const registry = defineRegistry<{ rank: number }, string[]>("ranked", {
      version: 2,
      realm,
      compare: (left, right) => left.rank - right.rank,
      compose: (items) => items.map((item) => String(item.rank)),
      fallback: ["fallback"],
    });
    const seen: string[][] = [];
    const stop = registry.watch((current) => seen.push(current.contributions.map((item) => String(item.rank))));

    const undoTwo = contribute(registry, { rank: 2 });
    const undoOne = contribute(registry, { rank: 1 });
    expect(registry.contributions.map((item) => item.rank)).toEqual([1, 2]);
    expect(resolveRegistry(registry)).toEqual(["1", "2"]);
    expect(seen).toEqual([["2"], ["1", "2"]]);

    const brokenWatcher = registry.watch(() => {
      throw new Error("watcher failed");
    });
    undoOne();
    expect(registry.errors).toHaveLength(1);
    brokenWatcher();
    stop();

    const broken = defineRegistry<number, number>("broken", {
      compose: () => {
        throw new Error("compose failed");
      },
      fallback: -1,
    });
    expect(resolveRegistry(broken)).toBe(-1);
    expect(broken.errors).toHaveLength(1);

    expect(registry.version).toBe(2);
    expect(registry.realm).toBe(realm);
    undoTwo();
  });
});
