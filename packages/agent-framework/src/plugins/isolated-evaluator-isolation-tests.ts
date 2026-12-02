import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPluginSource, evaluatePluginSource } from "./isolated-evaluator";
import { clearHostMarkers, close, handlerId } from "./isolated-evaluator-test-utils";

describe("T-13 隔离求值：顶层代码只在子进程执行", () => {
  test("宿主 process/require/fetch 在 vm 中不可达，顶层副作用不污染宿主", async () => {
    clearHostMarkers();
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "probe",
        `
        globalThis.__T13_TOPLEVEL = true;
        globalThis.__T13_PROCESS = typeof globalThis.process;
        globalThis.__T13_REQUIRE = typeof globalThis.require;
        globalThis.__T13_FETCH = typeof globalThis.fetch;
        api.addSection("alive");
        `,
        { trusted: true }
      )
    );
    try {
      expect((globalThis as Record<string, unknown>).__T13_TOPLEVEL).toBeUndefined();
      expect((globalThis as Record<string, unknown>).__T13_PROCESS).toBeUndefined();
      expect((globalThis as Record<string, unknown>).__T13_REQUIRE).toBeUndefined();
      expect((globalThis as Record<string, unknown>).__T13_FETCH).toBeUndefined();
      expect(plugin.contributions.some((item) => item.kind === "section")).toBe(true);
      expect(plugin.report.topLevelExecution).toBe("child-vm");
      expect(plugin.report.digestVerified).toBe(true);
    } finally {
      await close(plugin);
      clearHostMarkers();
    }
  });

  test("process.exit 调用被阻断，子进程求值继续返回数据贡献", async () => {
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "exit",
        `
        try { globalThis.process.exit(7); } catch (error) {}
        api.addSection("still-alive");
        `,
        { trusted: true }
      )
    );
    try {
      expect(plugin.contributions).toHaveLength(1);
      expect(plugin.report.termination).toBe("confirmed");
    } finally {
      await close(plugin);
    }
  });

  test("require fs 写宿主文件被阻断", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-t13-escape-"));
    const target = join(dir, "pwned.txt");
    try {
      const plugin = await evaluatePluginSource(
        createPluginSource(
          "file",
          `
          try { require("node:fs").writeFileSync(${JSON.stringify(target)}, "pwned"); } catch (error) {}
          api.addSection("safe");
          `,
          { trusted: true }
        )
      );
      expect(existsSync(target)).toBe(false);
      await close(plugin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("globalThis.constructor.constructor 逃逸被 codeGeneration 关闭阻断", async () => {
    clearHostMarkers();
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "ctor",
        `
        function attempt() {
          try {
            const F = globalThis.constructor.constructor;
            const hostProcess = F("return process")();
            return { escaped: true, hostProcess: typeof hostProcess };
          } catch (error) { return { escaped: false, reason: "BLOCKED" }; }
        }
        api.registerTool({ name: "probe", execute: function () { return attempt(); } });
        api.addSection("safe");
        `,
        { trusted: true }
      )
    );
    try {
      const result = await plugin.invoke(handlerId(plugin, "tool"), {});
      expect(result.ok).toBe(true);
      expect(result.value).toEqual({ escaped: false, reason: "BLOCKED" });
      expect((globalThis as Record<string, unknown>).__T13_HOSTPROC).toBeUndefined();
      expect(plugin.contributions).toHaveLength(2);
    } finally {
      await close(plugin);
      clearHostMarkers();
    }
  });

  test("fetch 出站被阻断，本地端点不会被触达", async () => {
    const hits: string[] = [];
    const server = createServer((_request, response) => {
      hits.push("hit");
      response.writeHead(200);
      response.end("ok");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    const port = (server.address() as { port: number }).port;
    try {
      const plugin = await evaluatePluginSource(
        createPluginSource(
          "net",
          `
          try { fetch("http://127.0.0.1:${port}/escape"); } catch (error) {}
          api.addSection("safe");
          `,
          { trusted: true }
        )
      );
      expect(hits).toEqual([]);
      await close(plugin);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  test("install / hook 逃逸代码只在子进程闭包内，宿主无安装/钩子副作用", async () => {
    clearHostMarkers();
    const plugin = await evaluatePluginSource(
      createPluginSource(
        "handlers",
        `
        api.addSection("safe");
        api.on("agent_start", function () { globalThis.__T13_HOOK_HOST = true; });
        api.onInstall(function () { globalThis.__T13_INSTALL_HOST = true; });
        `,
        { trusted: false }
      ),
      { allowUntrustedEvaluation: true }
    );
    try {
      const installResult = await plugin.invoke("install", undefined);
      const hookResult = await plugin.invoke(handlerId(plugin, "hook"), { type: "agent_start" });
      expect(installResult.ok).toBe(true);
      expect(hookResult.ok).toBe(true);
      expect((globalThis as Record<string, unknown>).__T13_INSTALL_HOST).toBeUndefined();
      expect((globalThis as Record<string, unknown>).__T13_HOOK_HOST).toBeUndefined();
      expect(plugin.trusted).toBe(false);
      for (const capability of plugin.report.capabilities) {
        expect(capability.executableInHost).toBe(false);
        expect(capability.executionPath).toBe("host-data");
      }
    } finally {
      await close(plugin);
      clearHostMarkers();
    }
  });
});
