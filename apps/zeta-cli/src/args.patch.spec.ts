import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args";

/**
 * T-38 / 汇合性：--patch 有序覆盖（后者胜）；--dump-config 显式 opt-in；未知参数零回归。
 */

describe("T-38 CLI 分层参数", () => {
  test("--patch 可重复且保序（后者覆盖前者）", () => {
    const parsed = parseArgs(["--patch", "a=1", "--patch", "b=2", "--patch", "a=3"]);
    expect(parsed.patchLayer).toEqual(["a=1", "b=2", "a=3"]);
  });

  test("--dump-config 显式开启；缺省 false", () => {
    expect(parseArgs([]).dumpConfig).toBe(false);
    expect(parseArgs(["--dump-config"]).dumpConfig).toBe(true);
  });

  test("--patch 格式校验（缺值/缺 = 显式拒绝）", () => {
    expect(() => parseArgs(["--patch"])).toThrow(/PATCH_VALUE_REQUIRED/);
    expect(() => parseArgs(["--patch", "--json"])).toThrow(/PATCH_VALUE_REQUIRED/);
    expect(() => parseArgs(["--patch", "bad"])).toThrow(/PATCH_FORMAT_INVALID/);
  });

  test("汇合性：同一参数集合不同顺序结果一致（patch 保序；其余标志无副作用）", () => {
    const a = parseArgs(["--headless", "--patch", "x=1", "--patch", "y=2", "go"]);
    const b = parseArgs(["--patch", "x=1", "--headless", "go", "--patch", "y=2"]);
    expect(a.mode).toBe(b.mode);
    expect(a.prompt).toBe(b.prompt);
    expect(a.patchLayer).toEqual(b.patchLayer);
    expect(a.dumpConfig).toBe(b.dumpConfig);
  });
});
