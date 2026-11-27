import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLATFORMS = ["windows-latest", "macos-latest", "ubuntu-latest"];

/**
 * 唯一基线权威（T-02 锚定）：期望 commit 只来自 baseline.json 单一配置，
 * 不再散落常量，也不再取实时 `git rev-parse HEAD`。
 */
export const BASELINE_CONFIG_PATH = ".handoff/evidence/D-00/baseline.json";

export function loadBaselineCommit(root = ROOT) {
  const data = JSON.parse(readFileSync(resolve(root, BASELINE_CONFIG_PATH), "utf8"));
  if (data?.schema !== 1 || typeof data.commit !== "string" || !/^[0-9a-f]{40}$/.test(data.commit)) {
    throw new Error("BASELINE_CONFIG_INVALID");
  }
  return data.commit.toLowerCase();
}

export function verifyCurrentCi(data, commit) {
  if (data?.schema !== 1) throw new Error("CI_SCHEMA_UNSUPPORTED");
  if (data.headSha !== commit) throw new Error(`CI_COMMIT_MISMATCH: expected ${commit}, got ${String(data.headSha)}`);
  if (data.conclusion !== "success") throw new Error(`CI_RUN_NOT_SUCCESS: ${String(data.conclusion)}`);
  for (const platform of PLATFORMS) {
    if (data.quality?.[platform] !== "success") throw new Error(`CI_PLATFORM_NOT_SUCCESS: ${platform}`);
  }
  if (!Number.isInteger(data.releaseMatrix?.total) || data.releaseMatrix.total < 1 ||
      data.releaseMatrix.success !== data.releaseMatrix.total) {
    throw new Error("CI_RELEASE_MATRIX_NOT_SUCCESS");
  }
  return Object.freeze({ commit, platforms: PLATFORMS.length, releaseMatrix: data.releaseMatrix.total });
}

/**
 * 归类当前 CI 证据状态：historical 证据显式判定为「需按基线重采」，
 * 不再落入 CI_COMMIT_MISMATCH 的歧义失败。
 */
export function classifyCurrentCi(data, commit) {
  if (data?.historical === true) {
    return {
      verdict: "historical",
      reasonCode: "CI_EVIDENCE_HISTORICAL",
      detail: `evidence headSha=${String(data.headSha)} marked historical; recollect at baseline ${commit}`,
    };
  }
  try {
    return { verdict: "pass", reasonCode: null, detail: verifyCurrentCi(data, commit) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { verdict: "fail", reasonCode: message.split(":")[0], detail: message };
  }
}

export function main(argv = process.argv.slice(2)) {
  const path = resolve(ROOT, argv[0] ?? "reports/ci-platform.json");
  const commit = loadBaselineCommit(ROOT);
  const verdict = classifyCurrentCi(JSON.parse(readFileSync(path, "utf8")), commit);
  if (verdict.verdict !== "pass") {
    console.error(`${verdict.verdict.toUpperCase()} current-ci: ${verdict.reasonCode} — ${verdict.detail}`);
    process.exit(1);
  }
  console.log(`PASS current-ci: commit=${verdict.detail.commit} platforms=${verdict.detail.platforms} release=${verdict.detail.releaseMatrix}`);
}

if (import.meta.main) main();
