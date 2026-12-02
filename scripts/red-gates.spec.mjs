import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { anchor } from "./red-cases/common.mjs";
import { assessLedger, classifyCase } from "./red-cases/ledger.mjs";

describe("T-03 RED 台账稳定锚点", () => {
  test("anchor(file, symbol) 生成文件#符号并拒绝行号与非法参数", () => {
    expect(anchor("packages\\a\\b.ts", "createAgent")).toBe("packages/a/b.ts#createAgent");
    expect(anchor("packages/a/b.ts", "FiberSystem.update")).toBe("packages/a/b.ts#FiberSystem.update");
    expect(() => anchor("packages/a/b.ts", "115-117")).toThrow(/ANCHOR_SYMBOL_INVALID/);
    expect(() => anchor("packages/a/b.ts:115", "createAgent")).toThrow(/ANCHOR_FILE_INVALID/);
    expect(() => anchor("packages/a/b.md", "createAgent")).toThrow(/ANCHOR_FILE_INVALID/);
  });

  test("expectation 必须有锚点且不得含行号范围", () => {
    const passed = { green: true, actual: "ok", reason: "", evidence: "e" };
    const anchored = classifyCase({ expectation: `${anchor("packages/a/b.ts", "createAgent")} 应恢复消息`, expected: "green" }, "case.mjs", passed, 1);
    expect(anchored.anchored).toBe(true);
    const legacy = classifyCase({ expectation: "packages/a/b.ts:115-117 应恢复消息", expected: "green" }, "case.mjs", passed, 1);
    expect(legacy.anchored).toBe(false);
    const bare = classifyCase({ expectation: "应恢复消息", expected: "green" }, "case.mjs", passed, 1);
    expect(bare.anchored).toBe(false);
  });

  test("NEEDS_FIXTURE 不调用 probe 也不会被判为 BROKEN", () => {
    const gate = {
      id: "RED-04",
      expected: "green",
      expectation: anchor("packages/a/b.ts", "promote"),
      needsFixture: "模块已删除",
    };
    const result = classifyCase(gate, "case.mjs", undefined, 0);
    expect(result.status).toBe("NEEDS_FIXTURE");
    expect(result.anchored).toBe(true);
    expect(result.reason).toBe("模块已删除");
  });

  test("四态裁决：预期 GREEN 实为 RED 失败，NEEDS_FIXTURE 不计红绿，锚点缺失失败", () => {
    const cases = [
      { id: "a", status: "RED", expected: "red", anchored: true },
      { id: "b", status: "GREEN", expected: "green", anchored: true },
      { id: "RED-17", status: "RED", expected: "green", anchored: true },
      { id: "d", status: "NEEDS_FIXTURE", expected: "green", anchored: true },
      { id: "e", status: "BROKEN", expected: "red", anchored: true },
      { id: "f", status: "GREEN", expected: "green", anchored: false },
    ];
    const verdict = assessLedger(cases);
    expect(verdict.total).toBe(6);
    expect(verdict.counts.red).toBe(2);
    expect(verdict.counts.green).toBe(2);
    expect(verdict.counts.needsFixture).toBe(1);
    expect(verdict.counts.broken).toBe(1);
    expect(verdict.counts.unanchored).toBe(1);
    expect(verdict.mismatches).toHaveLength(3);
    expect(verdict.mismatches.join("\n")).toContain("RED-17：预期 GREEN 实为 RED");
  });

  test("台账仍是原始 18 条，且每条 expectation 都使用 anchor", () => {
    const source = readFileSync(join(import.meta.dir, "red-gates.mjs"), "utf8");
    const paths = [...source.matchAll(/\"(\.\/red-cases\/[^\"]+\.case\.mjs)\"/g)].map((match) => match[1]);
    expect(paths).toHaveLength(18);
    for (const path of paths) {
      const text = readFileSync(join(import.meta.dir, path.replace(/^\.\//, "")), "utf8");
      expect(text, path).toContain("anchor(");
      expect(text, path).toContain("expected:");
    }
  });
});
