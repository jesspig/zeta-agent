import { describe, expect, test } from "bun:test";
import { evaluateCounts, parseBunTestCounts, parseCppSummary } from "./test-counts";

const BUN_OUTPUT = [
  "bun test v1.4.5 (a7733435c)",
  "",
  "packages/agent/src/example.spec.ts:",
  "(pass) example-ok [1.23ms]",
  " 5 pass",
  " 1707 pass",
  " 0 fail",
  "Ran 1707 tests across 325 files. [9.87s]",
].join("\n");

describe("parseBunTestCounts", () => {
  test("parse pass/fail/files from summary lines (last summary wins)", () => {
    expect(parseBunTestCounts(BUN_OUTPUT)).toEqual({ pass: 1707, fail: 0, files: 325 });
  });

  test("missing any count line returns null", () => {
    expect(parseBunTestCounts("")).toBeNull();
    expect(parseBunTestCounts(" 1707 pass\n 0 fail\n")).toBeNull();
    expect(parseBunTestCounts("Ran 1707 tests across 325 files.\n")).toBeNull();
  });
});

describe("parseCppSummary", () => {
  test("parses SUMMARY on the last line", () => {
    const text = "running cpp tests\nSUMMARY pass=12 fail=0 total=12\n";
    expect(parseCppSummary(text)).toEqual({ pass: 12, fail: 0, total: 12 });
  });

  test("multiple SUMMARY lines: last one wins", () => {
    const text = "SUMMARY pass=1 fail=1 total=2\nSUMMARY pass=12 fail=0 total=12";
    expect(parseCppSummary(text)).toEqual({ pass: 12, fail: 0, total: 12 });
  });

  test("missing summary returns null", () => {
    expect(parseCppSummary("running cpp tests\n")).toBeNull();
    expect(parseCppSummary("")).toBeNull();
  });
});

describe("evaluateCounts", () => {
  const green = {
    bun: { pass: 1800, fail: 0, files: 340 },
    cpp: { pass: 12, fail: 0, total: 12 },
    baseline: { pass: 1707, files: 325 },
    skipped: 0,
  };

  test("all green returns no problems", () => {
    expect(evaluateCounts(green)).toEqual([]);
  });

  test("bun null yields one problem", () => {
    const problems = evaluateCounts({ ...green, bun: null });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("bun test");
  });

  test("files below baseline yields a problem", () => {
    const problems = evaluateCounts({ ...green, bun: { pass: 1800, fail: 0, files: 324 } });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("324 < 325");
  });

  test("pass below baseline yields a problem", () => {
    const problems = evaluateCounts({ ...green, bun: { pass: 1706, fail: 0, files: 340 } });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("1706 < 1707");
  });

  test("skipped greater than zero yields a problem", () => {
    const problems = evaluateCounts({ ...green, skipped: 2 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("2");
  });

  test("cpp failures yield a problem", () => {
    const problems = evaluateCounts({ ...green, cpp: { pass: 10, fail: 2, total: 12 } });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("C++");
  });

  test("cpp absent yields no problem", () => {
    expect(evaluateCounts({ ...green, cpp: null })).toEqual([]);
  });
});
