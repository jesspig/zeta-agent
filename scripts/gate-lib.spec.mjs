import { expect, test } from "bun:test";
import { evidenceFileName, parseBunTestSummary } from "./gate-lib.mjs";

test("证据文件名使用跨平台安全字符", () => {
  expect(evidenceFileName("security:audit")).toBe("security-audit.txt");
  expect(evidenceFileName("tests:unit")).toBe("tests-unit.txt");
  expect(evidenceFileName("../security:audit")).toBe("..-security-audit.txt");
});

test("测试汇总只取独立汇总行，测试名中的 T-02 skip 不算跳过", () => {
  const out = [
    "(pass) T-02 skip 零容忍 > 静态 skipIf 命中 [0.10ms]",
    "(pass) T-09 第二套命名空间 [0.10ms]",
    " 114 pass",
    " 0 fail",
    " Ran 114 tests across 11 files.",
  ].join("\n");
  expect(parseBunTestSummary(out)).toEqual({ pass: 114, fail: 0, skip: 0, files: 11 });
  expect(parseBunTestSummary(out + "\n 2 skip\n")).toEqual({ pass: 114, fail: 0, skip: 2, files: 11 });
});
