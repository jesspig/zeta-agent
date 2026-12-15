import { describe, expect, test } from "bun:test";
import { buildManifest, compareVectorOutput, hashVector, normalizeStdout, verifyManifest } from "./golden-corpus";

const core = {
  id: "v1",
  mode: "print",
  argv: ["--headless", "hello"],
  expectedExitCode: 0,
  expectedStdoutLines: ["user: hello", "assistant: [echo] hello"],
};

function corpusWith(vectorCore: typeof core) {
  const vector = { ...vectorCore, sha256: hashVector(vectorCore) };
  const corpus = { schema: 1 as const, corpusVersion: 1, note: "test", vectors: [vector] };
  return { corpus, manifest: buildManifest(corpus) };
}

describe("golden-corpus", () => {
  test("规范序列化与键序无关且对内容敏感", () => {
    const reordered = { expectedStdoutLines: core.expectedStdoutLines, expectedExitCode: 0, argv: core.argv, mode: "print", id: "v1" };
    expect(hashVector(reordered)).toBe(hashVector(core));
    const changed = { ...core, expectedExitCode: 2 };
    expect(hashVector(changed)).not.toBe(hashVector(core));
  });

  test("清单校验识别内容篡改与清单缺失", () => {
    const { corpus, manifest } = corpusWith(core);
    expect(verifyManifest(corpus, manifest)).toHaveLength(0);
    const tampered = { ...corpus, vectors: [{ ...corpus.vectors[0]!, expectedExitCode: 9 }] };
    expect(verifyManifest(tampered, manifest).length).toBeGreaterThan(0);
    const missing = { ...manifest, vectors: [] };
    expect(verifyManifest(corpus, missing).length).toBeGreaterThan(0);
  });

  test("stdout 规范化只剥行尾回车与末尾空行，保留行内尾随空格", () => {
    const lines = normalizeStdout("user: \r\nassistant: [echo] \n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("user: ");
    expect(lines[1]).toBe("assistant: [echo] ");
  });

  test("比对输出能区分退出码、帧内容与 stderr 片段", () => {
    const good = compareVectorOutput(core, { exitCode: 0, stdout: "user: hello\nassistant: [echo] hello\n", stderr: "zeta: notice" });
    expect(good).toHaveLength(0);
    const badExit = compareVectorOutput(core, { exitCode: 2, stdout: "user: hello\nassistant: [echo] hello\n", stderr: "" });
    expect(badExit[0]).toContain("退出码不符");
    const badFrame = compareVectorOutput(core, { exitCode: 0, stdout: "user: hello\nassistant: other\n", stderr: "" });
    expect(badFrame[0]).toContain("第 2 行不符");
    const withStderr = { ...core, expectedStderrIncludes: "UNKNOWN_OPTION" };
    const badStderr = compareVectorOutput(withStderr, { exitCode: 0, stdout: "user: hello\nassistant: [echo] hello\n", stderr: "other" });
    expect(badStderr[0]).toContain("stderr 缺期望片段");
  });
});
