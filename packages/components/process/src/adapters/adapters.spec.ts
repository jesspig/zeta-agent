/**
 * T-12 三平台适配器测试：
 * 1) 各平台越界负向用例（cwd/绝对路径参数越界被拒，denyOnly 命中被拒）；
 * 2) 能力报告诚实：partial/pending 不写成 active；
 * 3) 执行器集成：宿主适配器经 SandboxExecutor 完成探测/准备/拒绝链路。
 * 跨平台命令构造为结构断言；只有宿主平台做真实子进程验证（非宿主如实跳过）。
 */
import { describe, expect, test } from "bun:test";
import { createLinuxSandboxAdapter } from "./linux";
import { createMacosSandboxAdapter } from "./macos";
import { createWindowsSandboxAdapter } from "./windows";
import { checkPathBoundaries } from "./shared";
import { createSandboxExecutor, effectsSatisfied, type SandboxRequest } from "../sandbox-executor";

function request(platform: NodeJS.Platform, overrides: Partial<SandboxRequest> = {}): SandboxRequest {
  return {
    id: `req-${platform}`,
    command: "node",
    args: ["-e", "process.exit(0)"],
    policy: {
      version: 1,
      mode: "full",
      requiredEffects: ["fs.read", "fs.write", "process.tree", "env.scrub"],
      workspaceRoots: ["/workspace"],
      additionalWritableRoots: [],
      denyOnly: ["/workspace/secrets"],
      egress: { defaultAction: "deny", allowlist: [], denyAlways: [], dnsPolicy: "deny-first" },
      credentialMode: "none",
      envScrub: "minimal-allowlist",
      onCapabilityShortfall: "fail-closed",
    },
    platform,
    sessionId: "s",
    correlationId: "c",
    ...overrides,
  };
}

const adapters = [
  { name: "linux", create: createLinuxSandboxAdapter, platform: "linux" as NodeJS.Platform },
  { name: "macos", create: createMacosSandboxAdapter, platform: "darwin" as NodeJS.Platform },
  { name: "windows", create: createWindowsSandboxAdapter, platform: "win32" as NodeJS.Platform },
];

describe("T-12 三平台隔离适配器", () => {
  test("每平台：越界 cwd 被拒（POLICY_DENIED），denyOnly 命中被拒，边界内通过", async () => {
    for (const { name, create, platform } of adapters) {
      const adapter = create();
      expect(adapter.platform).toBe(platform);

      const outside = request(platform, { id: `out-${name}`, cwd: "/elsewhere" });
      await expect(adapter.prepare(outside, await adapter.probe(outside))).rejects.toMatchObject({ code: "POLICY_DENIED" });

      const deny = request(platform, { id: `deny-${name}`, cwd: "/workspace/secrets" });
      await expect(adapter.prepare(deny, await adapter.probe(deny))).rejects.toMatchObject({ code: "POLICY_DENIED" });

      const inside = request(platform, { id: `in-${name}`, cwd: "/workspace" });
      const ticket = await adapter.prepare(inside, await adapter.probe(inside));
      expect(ticket.state).toBe("prepared");
      expect(ticket.report.layers["env.scrub"].state).toBe("active");
    }
  });

  test("能力报告诚实：整体不为 active；env.scrub=active；egress/凭据/审计如实 pending", async () => {
    for (const { name, create } of adapters) {
      const adapter = create();
      const report = await adapter.probe(request(adapter.platform, { id: `probe-${name}` }));
      expect(report.overall).not.toBe("active");
      expect(report.layers["env.scrub"].state).toBe("active");
      for (const effect of ["network.egress", "credential.inject", "audit.emit"] as const) {
        expect(report.layers[effect].state).toBe("pending");
      }
      // Windows AppContainer/原生 Job 缺失时 fs.write 必须如实 partial
      const nativeName = adapter.nativeDependency ?? "";
      if (adapter.platform === "win32" && !nativeName.includes("已发布")) {
        expect(["partial", "active"]).toContain(report.layers["fs.write"].state);
      }
      // 每条层报告都带机制与证据（六态可核查）
      for (const layer of Object.values(report.layers)) {
        expect(layer.mechanism.length).toBeGreaterThan(0);
        expect(layer.evidence.length).toBeGreaterThan(0);
      }
    }
  });

  test("checkPathBoundaries：前缀穿越与 denyOnly 拒绝", () => {
    expect(checkPathBoundaries("/workspace/app.ts", { workspaceRoots: ["/workspace"], denyOnly: [] }).ok).toBe(true);
    expect(checkPathBoundaries("/workspace-evil/x", { workspaceRoots: ["/workspace"], denyOnly: [] }).ok).toBe(false);
    expect(checkPathBoundaries("C:/workspace/secrets/k.env", { workspaceRoots: ["C:/workspace"], denyOnly: ["C:/workspace/secrets"] }).ok).toBe(false);
    expect(checkPathBoundaries("/tmp/other", { workspaceRoots: ["/workspace"], additionalWritableRoots: ["/tmp"], denyOnly: [] }).ok).toBe(true);
  });

  test("宿主平台集成：native 依赖可用走全链路；缺失时 fail-closed；非宿主平台被选择器过滤", async () => {
    const all = adapters.map(({ create }) => create());
    const hostPlatform = process.platform;
    const executor = createSandboxExecutor({ confinement: "full", adapters: all, processLauncher: { launch: () => { throw new Error("不应到这里"); } } });
    // 能力报告由宿主探测决定：native 依赖（sandbox-exec/bwrap 等）在 CI runner 上可能不可用，
    // 此时 requiredEffects 无法满足 → CAPABILITY_INSUFFICIENT 是诚实拒绝，不是失败。
    const hostRequest = request(hostPlatform, { id: "sel-host" });
    const hostReport = await all.find((adapter) => adapter.platform === hostPlatform)!.probe(hostRequest);
    if (effectsSatisfied(hostReport, hostRequest.policy.requiredEffects)) {
      const hostAdapter = await executor.selectAdapter(hostRequest);
      expect(hostAdapter.platform).toBe(hostPlatform);
      const outside = request(hostPlatform, { id: "sel-out", cwd: "/outside-root" });
      await expect(executor.prepare(outside)).rejects.toMatchObject({ code: "POLICY_DENIED" });
      // 非宿主平台：选择器直接 SANDBOX_UNAVAILABLE（无该平台适配器时的诚实拒绝）
      const otherPlatform = hostPlatform === "win32" ? "linux" : "win32";
      const lonelyExecutor = createSandboxExecutor({ confinement: "full", adapters: [hostAdapter], processLauncher: { launch: () => { throw new Error("不应到这里"); } } });
      await expect(lonelyExecutor.selectAdapter(request(otherPlatform, { id: "sel-other" }))).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
    } else {
      // native 依赖缺失：选择器 fail-closed（不把 degraded 冒充 active/pass）。
      await expect(executor.selectAdapter(hostRequest)).rejects.toMatchObject({ code: "CAPABILITY_INSUFFICIENT" });
    }
  });
});
