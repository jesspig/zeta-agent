import { describe, expect, test } from "bun:test";
import { createContext } from "@zeta-agent/framework";
import {
  createExperienceLibrary,
  createExperienceStore,
  type ExperienceEntry,
  type ExperienceScope,
} from "./experience";
import {
  contractDiff,
  experienceKey,
  experienceLibraryKey,
  queryAsync,
  queryLibraryAsync,
} from "./experience-contract";

/**
 * T-32 / AC-32：接口与注入点一致（AsyncIterable query + coeffect key + scoped library）；旧调用不回归。
 */

function entry(overrides: Partial<ExperienceEntry> = {}): ExperienceEntry {
  return {
    id: "e1",
    candidate: "c1",
    kind: "code",
    code: "alpha();",
    scores: { fitness: 0.5 },
    traces: ["full-trace-no-truncation"],
    ...overrides,
  };
}

function scope(): ExperienceScope {
  return { realm: Symbol("realm-a"), tenant: "tenant-a", domain: "zeta", mode: "live" };
}

describe("T-32 ExperienceStore 契约统一", () => {
  test("queryAsync 返回 AsyncIterable 且逐条原样（不裁剪 trace）", async () => {
    const store = createExperienceStore();
    const full = entry({ id: "a", traces: ["step-a", "step-b", "step-c"] });
    store.put(full);
    store.put(entry({ id: "b", kind: "score", code: "beta();" }));

    const stream = queryAsync(store, { candidate: "c1" });
    expect(typeof stream[Symbol.asyncIterator]).toBe("function");
    const collected: ExperienceEntry[] = [];
    for await (const item of stream) collected.push(item);
    expect(collected.map((e) => e.id)).toEqual(["a", "b"]);
    expect(collected[0]?.traces).toEqual(["step-a", "step-b", "step-c"]); // 原样
  });

  test("旧 query 数组调用零回归（.map 仍可用）", () => {
    const store = createExperienceStore();
    store.put(entry({ id: "a" }));
    expect(store.query({ candidate: "c1" }).map((item) => item.id)).toEqual(["a"]);
  });

  test("coeffect key 注入：ctx.set(experienceKey, store) 后可 get，不进 Σ", async () => {
    const store = createExperienceStore();
    store.put(entry());
    const ctx = createContext();
    ctx.set(experienceKey, store);
    expect(ctx.get(experienceKey)).toBe(store);
    await ctx.dispose();
  });

  test("scoped library AsyncIterable 适配 + 注入 library key", async () => {
    const store = createExperienceStore();
    const sc = scope();
    store.put(entry({ id: "in", domain: "zeta", mode: "live", realm: sc.realm, tenant: "tenant-a" }));
    store.put(entry({ id: "out", domain: "other", mode: "live", realm: sc.realm, tenant: "tenant-a" }));
    const library = createExperienceLibrary(store, sc);
    const items: ExperienceEntry[] = [];
    for await (const item of queryLibraryAsync(library, {})) items.push(item);
    expect(items.map((e) => e.id)).toEqual(["in"]); // realm/domain/mode 隔离

    const ctx = createContext();
    ctx.set(experienceLibraryKey, library);
    expect(ctx.get(experienceLibraryKey)).toBe(library);
    await ctx.dispose();
  });

  test("diff 契约投影：a/b/code/result 四字段（与持久化实现同一状态）", () => {
    const store = createExperienceStore();
    const sc = scope();
    store.put(entry({ id: "a", code: "v1();", scores: { fitness: 0.4 }, domain: "zeta", mode: "live", realm: sc.realm, tenant: "tenant-a" }));
    store.put(entry({ id: "b", code: "v2();", scores: { fitness: 0.7 }, domain: "zeta", mode: "live", realm: sc.realm, tenant: "tenant-a" }));
    const library = createExperienceLibrary(store, sc);
    const diff = contractDiff(library, "a", "b");
    expect(diff.a).toBe("a");
    expect(diff.b).toBe("b");
    expect(diff.code).toBe("v1();");
    expect(diff.result).toContain("fitness");
    // frontier/diff 与 store 同源（无双份状态）
    expect(library.frontier("fitness").map((e) => e.id)).toEqual(["b"]);
  });
});
