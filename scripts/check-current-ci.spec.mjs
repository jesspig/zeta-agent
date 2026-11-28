import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BASELINE_CONFIG_PATH, classifyCurrentCi, loadBaselineCommit, verifyCurrentCi } from "./check-current-ci.mjs";

const commit = "a".repeat(40);
function evidence(overrides = {}) {
  return {
    schema: 1,
    runId: 1,
    headSha: commit,
    conclusion: "success",
    quality: { "windows-latest": "success", "macos-latest": "success", "ubuntu-latest": "success" },
    releaseMatrix: { success: 36, total: 36 },
    ...overrides,
  };
}

describe("T-25 current CI evidence", () => {
  test("同一 commit 的三平台与 release 矩阵成功才通过", () => {
    expect(verifyCurrentCi(evidence(), commit)).toEqual({ commit, platforms: 3, releaseMatrix: 36 });
  });

  test("旧 commit、平台失败与矩阵不完整均失败", () => {
    expect(() => verifyCurrentCi(evidence({ headSha: "b".repeat(40) }), commit)).toThrow(/CI_COMMIT_MISMATCH/);
    expect(() => verifyCurrentCi(evidence({ quality: { "windows-latest": "success", "macos-latest": "failure", "ubuntu-latest": "success" } }), commit))
      .toThrow(/CI_PLATFORM_NOT_SUCCESS/);
    expect(() => verifyCurrentCi(evidence({ releaseMatrix: { success: 35, total: 36 } }), commit))
      .toThrow(/CI_RELEASE_MATRIX_NOT_SUCCESS/);
  });
});

describe("T-02 基线单一配置与 historical 判定", () => {
  test("loadBaselineCommit 从 baseline.json 单一配置读取合法 commit", () => {
    const root = mkdtempSync(join(tmpdir(), "zeta-baseline-"));
    try {
      const file = join(root, BASELINE_CONFIG_PATH);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ schema: 1, commit: "c".repeat(40) }), "utf8");
      expect(loadBaselineCommit(root)).toBe("c".repeat(40));
      writeFileSync(file, JSON.stringify({ schema: 1, commit: "nope" }), "utf8");
      expect(() => loadBaselineCommit(root)).toThrow(/BASELINE_CONFIG_INVALID/);
      writeFileSync(file, JSON.stringify({ schema: 2, commit: "c".repeat(40) }), "utf8");
      expect(() => loadBaselineCommit(root)).toThrow(/BASELINE_CONFIG_INVALID/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("historical 证据显式判定为需重采，不再报 CI_COMMIT_MISMATCH", () => {
    const verdict = classifyCurrentCi(evidence({ historical: true }), commit);
    expect(verdict.verdict).toBe("historical");
    expect(verdict.reasonCode).toBe("CI_EVIDENCE_HISTORICAL");
    expect(verdict.detail).toContain("recollect");
  });

  test("classifyCurrentCi 映射 pass 与 fail", () => {
    expect(classifyCurrentCi(evidence(), commit).verdict).toBe("pass");
    const bad = classifyCurrentCi(evidence({ headSha: "b".repeat(40) }), commit);
    expect(bad.verdict).toBe("fail");
    expect(bad.reasonCode).toBe("CI_COMMIT_MISMATCH");
  });
});
