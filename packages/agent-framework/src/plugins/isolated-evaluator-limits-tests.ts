import { describe, expect, test } from "bun:test";
import {
  PluginEvaluationError,
  createPluginSource,
  evaluatePluginSource,
  type PluginProcessLauncher,
} from "./isolated-evaluator";
import { close, handlerId } from "./isolated-evaluator-test-utils";

describe("T-13 隔离求值：摘要校验、资源上限与对账", () => {
  test("digest 篡改/格式非法/长度非法立即拒绝，且不创建子进程", async () => {
    const base = createPluginSource("digest", 'api.addSection("ok");', { trusted: true });
    let spawned = 0;
    const spawnImpl = (() => {
      throw new Error("SHOULD_NOT_SPAWN");
    }) as never;
    void spawned;
    await expect(
      evaluatePluginSource({ ...base, digest: `sha256:${"0".repeat(64)}` }, { spawnImpl })
    ).rejects.toThrow("PLUGIN_DIGEST_MISMATCH");
    await expect(
      evaluatePluginSource({ ...base, digest: "sha256:not-hex" }, { spawnImpl })
    ).rejects.toThrow("PLUGIN_DIGEST_INVALID_FORMAT");
    await expect(
      evaluatePluginSource({ ...base, source: "" }, { spawnImpl })
    ).rejects.toThrow("PLUGIN_SOURCE_LENGTH_INVALID");
  });

  test("顶层无限循环触发超时，返回 unknown 且带 DO_NOT_RETRY 对账标记", async () => {
    let error: PluginEvaluationError | undefined;
    try {
      await evaluatePluginSource(
        createPluginSource("loop", "while (true) {}", {
          trusted: true,
          limits: { timeoutMs: 120, invokeTimeoutMs: 200, maxOldSpaceMb: 64 },
        })
      );
    } catch (caught) {
      error = caught as PluginEvaluationError;
    }
    expect(error).toBeInstanceOf(PluginEvaluationError);
    expect(error?.code).toBe("PLUGIN_EVAL_TIMEOUT");
    expect(error?.termination).toBe("unknown");
    expect(error?.reconciliation).toContain("DO_NOT_RETRY");
  });

  test("外部取消触发失败关闭与 unknown 对账，不普通重试", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30);
    let error: PluginEvaluationError | undefined;
    try {
      await evaluatePluginSource(
        createPluginSource("slow", "while (true) {}", {
          trusted: true,
          limits: { timeoutMs: 500, invokeTimeoutMs: 200 },
        }),
        { signal: controller.signal }
      );
    } catch (caught) {
      error = caught as PluginEvaluationError;
    } finally {
      clearTimeout(timer);
    }
    expect(error?.code).toBe("PLUGIN_EVAL_ABORTED");
    expect(error?.termination).toBe("unknown");
    expect(error?.reconciliation).toContain("DO_NOT_RETRY");
  });

  test("handler 永不 settle 时按 unknown 对账终止，不重试", async () => {
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "hang",
        `api.registerTool({ name: "hang", execute: function () { return new Promise(function () {}); } });`,
        { trusted: true, limits: { timeoutMs: 2000, invokeTimeoutMs: 80 } }
      )
    );
    try {
      const result = await plugin.invoke(handlerId(plugin, "tool"), {});
      expect(result.ok).toBe(false);
      expect(result.error).toContain("PLUGIN_INVOKE_TIMEOUT");
      expect(result.reconciliation).toContain("DO_NOT_RETRY");
      expect(plugin.report.termination).toBe("unknown");
      expect(plugin.closed).toBe(true);
    } finally {
      await close(plugin);
    }
  });

  test("贡献数量上限拒绝超大结果", async () => {
    let error: PluginEvaluationError | undefined;
    try {
      await evaluatePluginSource(
        createPluginSource(
          "many",
          `for (var i = 0; i < 50; i += 1) api.addSection("s" + i);`,
          { trusted: true, limits: { timeoutMs: 1000, maxContributions: 5 } }
        )
      );
    } catch (caught) {
      error = caught as PluginEvaluationError;
    }
    expect(error?.code).toBe("PLUGIN_CONTRIBUTION_LIMIT");
  });

  test("超长输出按 UTF-8 字节拒绝，并终止子进程且带 unknown 对账", async () => {
    const source = createPluginSource("huge-output", 'api.addSection("ok");', {
      trusted: true,
      limits: { maxOutputBytes: 1024 },
    });
    let killed = 0;
    let exit!: () => void;
    const exited = new Promise<number | null>((done) => { exit = () => done(1); });
    const launcher: PluginProcessLauncher = {
      spawn() {
        return {
          stdin: { write() {}, end() {} },
          stdout: (async function* () {
            yield "Ω".repeat(700);
          })(),
          stderr: null,
          exited,
          kill() {
            killed += 1;
            exit();
          },
        };
      },
    };
    let error: PluginEvaluationError | undefined;
    try {
      await evaluatePluginSource(source, { launcher });
    } catch (caught) {
      error = caught as PluginEvaluationError;
    }
    expect(error?.code).toBe("PLUGIN_OUTPUT_LIMIT");
    expect(error?.termination).toBe("unknown");
    expect(error?.reconciliation).toContain("DO_NOT_RETRY");
    expect(killed).toBe(1);
  });

  test("阈值内大对象经 IPC 正常返回，不因字节计数被误杀", async () => {
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "big-object",
        `api.registerTool({ name: "big", execute: function () {
          return { values: Array.from({ length: 20000 }, function (_, i) { return i; }) };
        } });`,
        { trusted: true, limits: { maxOutputBytes: 512 * 1024, invokeTimeoutMs: 5000 } }
      )
    );
    try {
      const result = await plugin.invoke(handlerId(plugin, "tool"), {});
      expect(result.ok).toBe(true);
      expect((result.value as { values: readonly number[] }).values).toHaveLength(20000);
      expect(plugin.closed).toBe(false);
      expect(plugin.report.termination).toBe("confirmed");
    } finally {
      await close(plugin);
    }
  });

});
