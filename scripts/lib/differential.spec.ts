// 帧规范化复用 golden-corpus 的 normalizeStdout（剥行尾回车与末尾空行）；
// JSON 行在规范化后解析、递归剔除已知耗时键并按排序键重序列化再比对。
import { describe, expect, test } from "bun:test";
import { buildReport, comparePair } from "./differential";

function run(overrides: { exitCode?: number | null; stdout?: string; stderr?: string; timedOut?: boolean; spawnError?: string }) {
  return {
    exitCode: overrides.exitCode ?? 0,
    stdout: overrides.stdout ?? "user: hi\nassistant: [echo] hi\n",
    stderr: overrides.stderr ?? "",
    ...(overrides.timedOut !== undefined ? { timedOut: overrides.timedOut } : {}),
    ...(overrides.spawnError !== undefined ? { spawnError: overrides.spawnError } : {}),
  };
}

describe("comparePair", () => {
  test("两端语义帧一致（含回车与末尾空行规范化）时相等", () => {
    const a = run({ stdout: "user: hi\r\nassistant: [echo] hi\r\n\n" });
    const b = run({ stdout: "user: hi\nassistant: [echo] hi\n" });
    const result = comparePair("v-equal", a, b);
    expect(result.status).toBe("equal");
    expect(result.categories).toEqual([]);
    expect(result.detail).toContain("一致");
  });

  test("退出码不同归类 exit-code 并计失败", () => {
    const result = comparePair("v-exit", run({ exitCode: 0 }), run({ exitCode: 2 }));
    expect(result.status).toBe("different");
    expect(result.categories).toContain("exit-code");
    expect(result.detail).toContain("退出码不同");
  });

  test("stdout 行数不同归类 frame-lines 而非 frame-content", () => {
    const result = comparePair("v-lines", run({}), run({ stdout: "user: hi\n" }));
    expect(result.status).toBe("different");
    expect(result.categories).toContain("frame-lines");
    expect(result.categories).not.toContain("frame-content");
  });

  test("同行数内容不同归类 frame-content 并给出首异行号", () => {
    const result = comparePair("v-content", run({}), run({ stdout: "user: hi\nassistant: other\n" }));
    expect(result.status).toBe("different");
    expect(result.categories).toEqual(["frame-content"]);
    expect(result.detail).toContain("首异行 2");
  });

  test("仅 stderr 不同归类 stderr-only 且不计失败", () => {
    const result = comparePair("v-stderr", run({ stderr: "notice a" }), run({ stderr: "notice b" }));
    expect(result.status).toBe("equal");
    expect(result.categories).toEqual(["stderr-only"]);
    const report = buildReport({ mode: "self-check-ts", aLabel: "ts-a", bLabel: "ts-b", corpusVersion: 1 }, [result]);
    expect(report.failed).toBe(0);
    expect(report.equal).toBe(1);
    expect(report.byCategory["stderr-only"]).toBe(1);
  });

  test("任一端超时归类 timeout 并计失败", () => {
    const result = comparePair("v-timeout", run({ timedOut: true, exitCode: null }), run({ exitCode: null }));
    expect(result.categories).toContain("timeout");
    expect(result.status).toBe("different");
  });

  test("任一端 spawn 错误归类 spawn-error 并计失败", () => {
    const result = comparePair("v-spawn", run({ spawnError: "ENOENT missing-bin", exitCode: null }), run({ exitCode: null }));
    expect(result.categories).toContain("spawn-error");
    expect(result.status).toBe("different");
  });

  test("JSON 行仅耗时键不同视为相等", () => {
    const a = run({ stdout: "{\"type\":\"turn_end\",\"durationMs\":12,\"message\":{\"elapsed\":3,\"content\":\"hi\"}}\n" });
    const b = run({ stdout: "{\"message\":{\"content\":\"hi\"},\"type\":\"turn_end\",\"durationMs\":99}\n" });
    const result = comparePair("v-duration", a, b);
    expect(result.status).toBe("equal");
    expect(result.categories).toEqual([]);
  });

  test("JSON 行非耗时字段不同仍归类 frame-content", () => {
    const a = run({ stdout: "{\"type\":\"turn_end\",\"durationMs\":12}\n" });
    const b = run({ stdout: "{\"type\":\"turn_start\",\"durationMs\":12}\n" });
    const result = comparePair("v-json-content", a, b);
    expect(result.categories).toEqual(["frame-content"]);
    expect(result.detail).toContain("首异行 1");
  });
});

describe("buildReport", () => {
  test("汇总计数与分类计数准确", () => {
    const entries = [
      comparePair("ok", run({}), run({})),
      comparePair("bad-exit", run({ exitCode: 0 }), run({ exitCode: 1 })),
      comparePair("only-stderr", run({ stderr: "a" }), run({ stderr: "b" })),
      comparePair("bad-lines", run({}), run({ stdout: "only\n" })),
    ];
    const report = buildReport({ mode: "dual-binary", aLabel: "bin-a", bLabel: "bin-b", corpusVersion: 1 }, entries);
    expect(report.mode).toBe("dual-binary");
    expect(report.aLabel).toBe("bin-a");
    expect(report.bLabel).toBe("bin-b");
    expect(report.corpusVersion).toBe(1);
    expect(report.total).toBe(4);
    expect(report.equal).toBe(2);
    expect(report.failed).toBe(2);
    expect(report.byCategory["exit-code"]).toBe(1);
    expect(report.byCategory["stderr-only"]).toBe(1);
    expect(report.byCategory["frame-lines"]).toBe(1);
    expect(report.entries.map((e) => e.id)).toEqual(["ok", "bad-exit", "only-stderr", "bad-lines"]);
  });

  test("空条目报告全零", () => {
    const report = buildReport({ mode: "self-check-ts", aLabel: "ts-a", bLabel: "ts-b", corpusVersion: 1 }, []);
    expect(report.total).toBe(0);
    expect(report.equal).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.byCategory).toEqual({});
  });
});
