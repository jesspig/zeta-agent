import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPluginSource, evaluatePluginSource, translateIsolatedContributions, type InvocationGate } from "./isolated-evaluator";
import { close, handlerId } from "./isolated-evaluator-test-utils";

describe("T-13 隔离求值：trusted 正向路径与受限代理", () => {
  test("可信插件的 tool/install/hook 经 IPC 真执行，section 为数据贡献", async () => {
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "good",
        `
        api.addSection("TRUSTED SECTION");
        api.registerTool({
          name: "add",
          parameters: [{ name: "a", type: "number", required: true }],
          execute: function (input) { return { sum: input.a + 1 }; }
        });
        api.on("agent_start", function (event) { return event.type; });
        api.onInstall(function () { return "installed"; });
        `,
        { trusted: true }
      )
    );
    try {
      expect(plugin.trusted).toBe(true);
      expect(plugin.installRegistered).toBe(true);
      expect(plugin.report.capabilities.find((item) => item.kind === "tool")?.executionPath).toBe("child-vm-ipc");

      const translated = translateIsolatedContributions(plugin);
      const tool = translated.find((item) => item.kind === "tool");
      expect(tool).toBeDefined();
      if (tool?.kind !== "tool") throw new Error("missing tool");
      expect(tool.tool.name).toBe("add");
      expect(tool.tool.parameters?.[0]?.name).toBe("a");
      const execute = tool.tool.execute as (input: unknown) => unknown;
      expect(await execute({ a: 1 })).toEqual({ sum: 2 });

      plugin.install();
      const installResult = await plugin.installPromise;
      expect(installResult?.ok).toBe(true);
      expect(installResult?.value).toBe("installed");

      const hookResult = await plugin.invoke(handlerId(plugin, "hook"), { type: "agent_start" });
      expect(hookResult.ok).toBe(true);
      expect(hookResult.value).toBe("agent_start");
    } finally {
      await close(plugin);
    }
  });

  test("InvocationGate 在 IPC 之前拒绝调用，宿主不触达子进程", async () => {
    const calls: string[] = [];
    const gate: InvocationGate = {
      check(request) {
        calls.push(`${request.kind}:${request.handlerId}`);
        if (typeof (request.event as { readonly url?: unknown } | undefined)?.url === "string") {
          throw new Error("EGRESS_DENIED");
        }
      },
    };
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "gated",
        `api.registerTool({ name: "net", execute: function () { return "reached"; } });`,
        { trusted: true }
      ),
      { invocationGate: gate }
    );
    try {
      const denied = await plugin.invoke(handlerId(plugin, "tool"), { url: "http://example.test" });
      expect(denied.ok).toBe(false);
      expect(denied.error).toBe("EGRESS_DENIED");
      expect(calls).toHaveLength(1);

      const allowed = await plugin.invoke(handlerId(plugin, "tool"), {});
      expect(allowed.ok).toBe(true);
      expect(allowed.value).toBe("reached");
      expect(calls).toHaveLength(2);
    } finally {
      await close(plugin);
    }
  });

  test("terminate 明确终止子进程并报告 confirmed", async () => {
    const plugin = await evaluatePluginSource(
      createPluginSource("term", `api.addSection("x");`, { trusted: true })
    );
    const state = await plugin.terminate();
    expect(state.termination).toBe("confirmed");
    expect(plugin.closed).toBe(true);
    expect(plugin.report.termination).toBe("confirmed");
  });

  test("临时文件写入 fixture 自身可用（确保逃逸测试的文件断言非假阳性）", () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-t13-control-"));
    const target = join(dir, "control.txt");
    writeFileSync(target, "ok");
    expect(existsSync(target)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(target)).toBe(false);
  });
});
