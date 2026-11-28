import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  clearStaleLock,
  createFileLogSink,
  formatKeyValue,
  formatLogLine,
  lazyRunId,
  listLockDirs,
  type StructuredLogMessage,
} from "./structured-log";

/**
 * T-27 / AC-27：LogMessage 字段齐全；formatter/flatten；多进程日志不丢不乱；
 * 文件 sink 就地压缩、mkdir 原子锁 + stale 清理。
 */

const msg = (over: Partial<StructuredLogMessage> = {}): StructuredLogMessage => ({
  fiberUid: "f-1",
  runId: "run-1",
  level: "info",
  message: "hello",
  ...over,
});

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-t27-"));
  return dir;
}

describe("T-27 结构化日志与文件 sink", () => {
  test("formatter：timestamp level run + flattened k=v，含空白值 JSON.stringify", () => {
    const line = formatLogLine(msg({ ts: 1700000000000, name: "agent-core", args: ["plain", "two words", { a: 1 }] }));
    expect(line).toContain("2023-11-14T22:13:20.000Z info run-1");
    expect(line).toContain("name=agent-core");
    expect(line).toContain("fiber=f-1");
    expect(line).toContain('arg1="two words"');
    expect(line).toContain("hello");
  });

  test("flatten WeakSet 防循环引用；symbol 值安全", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(formatKeyValue("x", cyclic)).toContain("<circular>");
    expect(formatKeyValue("realm", Symbol("tenant-a"))).toContain("Symbol");
  });

  test("全字段：sn/ts/name/tenantRealm/fiber:WeakRef/args 均可见且不持有强引用", () => {
    const target = { name: "plugin-x" };
    const ref = new WeakRef(target);
    const line = formatLogLine(msg({
      sn: 7,
      ts: 1700000000000,
      name: "p",
      tenantRealm: Symbol("realm-1"),
      fiber: ref,
      args: ["x"],
    }));
    expect(line).toContain("component=plugin-x");
    expect(line).toContain("realm=realm-1");
    expect(line).toContain("arg0=x");
  });

  test("懒生成 runId：跨进程因果 ID 只生成一次", () => {
    const next = lazyRunId(() => "abcd1234");
    expect(next()).toBe("abcd1234");
    expect(next()).toBe("abcd1234");
  });

  test("文件 sink：O_APPEND 写入 + 就地压缩计数 + stale 锁清理", () => {
    const dir = tmp();
    try {
      const path = join(dir, "app.log");
      const sink = createFileLogSink({ path, compactThresholdBytes: 10 });
      sink.write(msg({ message: "line1" }));
      sink.write(msg({ message: "line2" }));
      const text = readFileSync(path, "utf8");
      expect(text).toContain("line1");
      expect(text).toContain("line2");
      expect(sink.stats().compactions).toBeGreaterThan(0);
      expect(listLockDirs(dir)).toEqual([]); // 锁已释放，无残留
      sink.close();

      // 手工制造 stale 锁（mtime 早于阈值）→ clearStaleLock 清理
      const lockDir = `${path}.lock`;
      writeFileSync(lockDir, "stale");
      const old = Date.now() - 120_000;
      const { utimesSync } = require("node:fs");
      utimesSync(lockDir, old / 1000, old / 1000);
      expect(existsSync(lockDir)).toBe(true);
      expect(clearStaleLock(path, 60_000)).toBe(true);
      expect(existsSync(lockDir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("多进程写同一文件：不丢不乱（原子 append，每行完整）", () => {
    const dir = tmp();
    try {
      const path = join(dir, "multi.log");
      const runnerDir = join(process.cwd(), "packages/components/observability/src/__fixtures__");
      mkdirSync(runnerDir, { recursive: true });
      const runner = join(runnerDir, "t27-log-writer.ts");
      writeFileSync(runner, [
        `import { createFileLogSink } from "${join(process.cwd(), "packages/components/observability/src/structured-log.ts").replace(/\\/g, "/")}";`,
        `const sink = createFileLogSink({ path: ${JSON.stringify(path)} });`,
        `for (let i = 0; i < 50; i += 1) sink.write({ fiberUid: "f", runId: "r", level: "info", message: "worker-${process.pid}-" + i });`,
        `sink.close();`,
      ].join("\n"));
      const proc1 = spawnSync(process.execPath, [runner], { cwd: process.cwd(), encoding: "utf8", timeout: 30_000 });
      const proc2 = spawnSync(process.execPath, [runner], { cwd: process.cwd(), encoding: "utf8", timeout: 30_000 });
      expect(proc1.status).toBe(0);
      expect(proc2.status).toBe(0);
      const lines = readFileSync(path, "utf8").split("\n").filter((line) => line.includes("worker-"));
      expect(lines).toHaveLength(100);
      // 每行格式完整（timestamp level run ... message）
      for (const line of lines) expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T.* info r .* worker-\d+-\d+$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
