import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultRuntime } from "./runtime";
import { createTrustGate } from "../resources/trust";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("WAIT_FOR_TIMEOUT");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-runtime-hmr-"));
  dirs.push(dir);
  return dir;
}

describe("T-15 默认装配接入插件 HMR", () => {
  test("hotReloadDirs 装配真实 file watcher 并随 runtime dispose 撤销", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "plugin.ts"), 'export default { name: "plugin", version: 1 };\n');

    const runtime = await createDefaultRuntime({
      includeBuiltins: false,
      hotReloadDirs: [dir],
      trustGate: createTrustGate([dir]),
    });
    expect(runtime.hotReload).toBeDefined();
    const fiber = runtime.hotReload?.fiberOf("plugin.ts");
    expect(fiber).toBeDefined();
    const installedFiber = fiber;
    expect(fiber?.state.kind).toBe("ACTIVE");
    expect(runtime.hotReload?.revisionOf("plugin.ts")).toBe(1);

    await runtime.dispose();
    expect(installedFiber?.state.kind).toBe("DISPOSED");
  });

  test("真实文件变更经自动 watcher 不重启生效，其他 unit 状态保留", async () => {
    const dir = tempDir();
    const changed = join(dir, "plugin.ts");
    const untouched = join(dir, "stable.ts");
    writeFileSync(changed, 'export default { name: "plugin", version: 1 };\n');
    writeFileSync(untouched, 'export default { name: "stable", version: 1 };\n');

    const runtime = await createDefaultRuntime({
      includeBuiltins: false,
      hotReloadDirs: [dir],
      trustGate: createTrustGate([dir]),
    });
    const hotReload = runtime.hotReload!;
    const before = asRecord(hotReload.valueOf("plugin.ts"));
    const untouchedFiber = hotReload.fiberOf("stable.ts");
    expect(before.version).toBe(1);

    writeFileSync(changed, 'export default { name: "plugin", version: 2 };\n');
    await waitFor(() => asRecord(hotReload.valueOf("plugin.ts")).version === 2);

    expect(hotReload.revisionOf("plugin.ts")).toBe(2);
    expect(hotReload.revisionOf("stable.ts")).toBe(1);
    expect(hotReload.fiberOf("plugin.ts")?.state.kind).toBe("ACTIVE");
    expect(hotReload.fiberOf("stable.ts")).toBe(untouchedFiber);
    await runtime.dispose();
  });

  test("真实插件文件变更替换工具/section；dispose 停止 watcher/HMR 队列且幂等", async () => {
    const dir = tempDir();
    const file = join(dir, "plugin.ts");
    // compat 风味：经隔离求值桥注册真实贡献（工具走 IPC 代理，宿主不执行插件代码）。
    const source = (version: string): string =>
      `api.addSection("HOT:${version}");\napi.registerTool({ name: "hotping", execute: async () => "${version}" });\n`;
    writeFileSync(file, source("v1"));
    const runtime = await createDefaultRuntime({
      includeBuiltins: false,
      hotReloadDirs: [dir],
      trustGate: createTrustGate([dir]),
    });
    expect(runtime.agent.toolNames).toContain("hotping");
    expect(runtime.agent.pluginSections.map((item) => item.text)).toContain("HOT:v1");
    const firstGeneration = runtime.agent.hotPluginGenerations[0]!;
    expect(firstGeneration.status).toBe("ACTIVE");

    writeFileSync(file, source("v2"));
    await waitFor(() => runtime.agent.pluginSections.some((item) => item.text === "HOT:v2"));
    expect(runtime.hotReload!.revisionOf("plugin.ts")).toBe(2);
    expect(runtime.agent.pluginSections.map((item) => item.text)).not.toContain("HOT:v1");
    expect(firstGeneration.status).toBe("DISPOSED");
    expect(firstGeneration.disposeCount).toBe(1);

    const firstDisposal = runtime.dispose();
    expect(runtime.dispose()).toBe(firstDisposal);
    await firstDisposal;
    expect(runtime.agent.disposed).toBe(true);
    expect(runtime.hotReload!.controller.closed).toBe(true);
    await expect(runtime.hotReload!.flush()).rejects.toThrow(/HMR_CLOSED/);
    await expect(runtime.agent.prompt("after-dispose")).rejects.toThrow(/AGENT_DISPOSED/);
  });

  test("T-15 未授权项目：热替换求值默认拒绝；显式授权后生效并进入审计", async () => {
    const dir = tempDir();
    const file = join(dir, "plugin.ts");
    writeFileSync(file, 'api.registerTool({ name: "gated", execute: async () => "ok" });\n');

    // 默认装配：信任门空授权 → 求值被拒（fail-closed），无可执行项注册。
    const runtime = await createDefaultRuntime({ includeBuiltins: false, hotReloadDirs: [dir] });
    expect(runtime.hotReload).toBeDefined();
    await runtime.hotReload!.ready();
    expect(runtime.agent.toolNames).not.toContain("gated");
    expect(runtime.hotReload!.failed()).toContain("plugin.ts");
    expect(runtime.trustAudit).toHaveLength(0);

    // 显式授权（trustGate.authorize 是授权命令入口）：变更进入审计。
    runtime.trustGate.authorize(dir);
    expect(runtime.trustAudit).toHaveLength(1);
    expect(runtime.trustAudit[0]!.toolName).toBe("authorize");
    expect(runtime.trustAudit[0]!.actor).toBe("trust-gate");
    expect(runtime.trustAudit[0]!.decision).toBe("allowed");

    // 授权后重新落脏求值：工具经隔离求值 + 审查放行注册。
    runtime.hotReload!.markDirty([file]);
    await runtime.hotReload!.flush();
    expect(runtime.agent.toolNames).toContain("gated");

    // 撤销授权：变更进入审计且新求值被拒（存量世代按既有契约保留）。
    runtime.trustGate.revoke(dir);
    expect(runtime.trustAudit).toHaveLength(2);
    expect(runtime.trustAudit[1]!.toolName).toBe("revoke");
    await runtime.dispose();
  });

  test("T-15 项目级资源未经授权 load 明确拒绝（TRUST_REQUIRED）", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "skills"), { recursive: true });
    writeFileSync(join(dir, "skills", "SKILL.md"), "---\nname: demo\ndescription: d\n---\nbody\n");
    const runtime = await createDefaultRuntime({
      includeBuiltins: false,
      projectRoot: dir,
    });
    const entries = runtime.resources.discover().entries.filter((item) => item.scope === "project");
    expect(entries.length).toBeGreaterThan(0);
    expect(() => runtime.resources.load(entries[0]!.id)).toThrow(/TRUST_REQUIRED/);
    runtime.trustGate.authorize(dir);
    expect(() => runtime.resources.load(entries[0]!.id)).not.toThrow();
    await runtime.dispose();
  });
});
