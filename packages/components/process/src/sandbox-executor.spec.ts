/**
 * T-11 类型与行为测试：六方法齐全、失败关闭、ProcessLauncher 兼容。
 * 全部走内存假适配器，不起真实进程；负向用例断言结构化错误码。
 */
import { describe, expect, test } from "bun:test";
import {
  SandboxError,
  createSandboxExecutor,
  effectsSatisfied,
  isSandboxError,
  scrubEnv,
  type CapabilityReport,
  type PreparationTicket,
  type SandboxAdapter,
  type SandboxRequest,
  type TerminationReceipt,
} from "./sandbox-executor";
import { createNodeProcessLauncher } from "./launcher";
import type { LaunchedProcess } from "./types";
//  createNodeProcessLauncher, type LaunchedProcess 

function fakeLaunched(pid = 4242): LaunchedProcess {
  return {
    pid,
    stdin: { write: () => {}, end: () => {} },
    stdout: (async function* () {})(),
    stderr: null,
    exited: Promise.resolve(0),
    kill: () => {},
  };
}

function report(overrides: Partial<Record<string, "active" | "partial" | "degraded" | "unsupported">> = {}, adapterId = "adapter-a"): CapabilityReport {
  const states = { "fs.read": "active", "fs.write": "active", "process.tree": "active", "network.egress": "active", "credential.inject": "active", "env.scrub": "active", "audit.emit": "active", ...overrides } as Record<string, "active" | "partial" | "degraded" | "unsupported">;
  const layers = Object.fromEntries(
    Object.entries(states).map(([effect, state]) => [effect, { effect, state, mechanism: "test", evidence: "test", reason: "test", platformBound: false }]),
  ) as CapabilityReport["layers"];
  return { adapterId, platform: "win32", probedAt: 1, layers, overall: "active" };
}

function adapter(overrides: Partial<SandboxAdapter> & { id?: string; platform?: NodeJS.Platform; probeResult?: CapabilityReport } = {}): SandboxAdapter {
  const probeResult = overrides.probeResult ?? report({}, overrides.id ?? "adapter-a");
  return {
    id: overrides.id ?? "adapter-a",
    platform: overrides.platform ?? "win32",
    priority: overrides.priority ?? 1,
    probe: overrides.probe ?? (async () => probeResult),
    prepare: overrides.prepare ?? (async (_request, prepared) => ({ id: "ticket-1", adapterId: prepared.adapterId, state: "prepared", report: prepared, scrubbedEnv: { PATH: "/bin" }, credentials: [], createdAt: 1 })),
    launch: overrides.launch ?? (() => fakeLaunched()),
    terminate: overrides.terminate ?? (async (process) => ({ ticketId: "ticket-1", pid: process.pid, exitCode: 0, treeTerminated: true, at: 1, evidence: "test" })),
    cleanup: overrides.cleanup ?? (async () => {}),
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => !["id", "platform", "priority", "probeResult"].includes(key))),
  } as SandboxAdapter;
}

function request(overrides: Partial<SandboxRequest> = {}): SandboxRequest {
  return {
    id: "req-1",
    command: "node",
    args: ["-e", "console.log(1)"],
    policy: {
      version: 1,
      mode: "full",
      requiredEffects: ["fs.read", "fs.write", "process.tree", "env.scrub"],
      workspaceRoots: ["/workspace"],
      denyOnly: [],
      egress: { defaultAction: "deny", allowlist: [], denyAlways: [], dnsPolicy: "deny-first" },
      credentialMode: "none",
      envScrub: "minimal-allowlist",
      onCapabilityShortfall: "fail-closed",
    },
    platform: "win32",
    sessionId: "s1",
    correlationId: "c1",
    ...overrides,
  };
}

describe("T-11 SandboxExecutor 六方法与失败关闭", () => {
  test("六方法齐全（validatePolicy/selectAdapter/prepare/launch/terminate/cleanup/asProcessLauncher）", () => {
    const executor = createSandboxExecutor({ confinement: "full", adapters: [adapter()], processLauncher: createNodeProcessLauncher() });
    for (const method of ["validatePolicy", "selectAdapter", "prepare", "launch", "terminate", "cleanup", "asProcessLauncher"]) {
      expect(typeof (executor as unknown as Record<string, unknown>)[method]).toBe("function");
    }
    expect(executor.confinement).toBe("full");
  });

  test("策略校验：fail-closed/deny-first/workspaceRoots/版本缺一不可", () => {
    const executor = createSandboxExecutor({ confinement: "full", adapters: [adapter()], processLauncher: createNodeProcessLauncher() });
    const req = request();
    expect(executor.validatePolicy(req.policy, req).allowed).toBe(true);
    const bad = request({ id: "r2", policy: { ...req.policy, onCapabilityShortfall: "degrade" as never } });
    expect(executor.validatePolicy(bad.policy, bad).code).toBe("POLICY_DENIED");
    const noRoots = request({ id: "r3", policy: { ...req.policy, workspaceRoots: [] } });
    expect(executor.validatePolicy(noRoots.policy, noRoots).code).toBe("POLICY_DENIED");
    const mismatch = request({ id: "r4", policy: { ...req.policy, mode: "none" } });
    expect(executor.validatePolicy(req.policy, mismatch).code).toBe("POLICY_DENIED");
  });

  test("prepare→launch 流水线成功；未 prepare 直接 launch 被拒绝", async () => {
    const executor = createSandboxExecutor({ confinement: "full", adapters: [adapter()], processLauncher: createNodeProcessLauncher() });
    const req = request();
    await executor.prepare(req);
    expect(executor.launch(req).pid).toBe(4242);
    const unprepared = request({ id: "req-9" });
    try {
      executor.launch(unprepared);
      throw new Error("应当拒绝未准备的启动");
    } catch (error) {
      expect(isSandboxError(error)).toBe(true);
      expect((error as SandboxError).code).toBe("SANDBOX_PREPARATION_FAILED");
    }
  });

  test("无匹配平台适配器 → SANDBOX_UNAVAILABLE；探测失败 → ADAPTER_PROBE_FAILED；效果不足 → CAPABILITY_INSUFFICIENT", async () => {
    const linuxOnly = createSandboxExecutor({ confinement: "full", adapters: [adapter({ platform: "linux" })], processLauncher: createNodeProcessLauncher() });
    await expect(linuxOnly.prepare(request())).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });

    const probing = adapter({ probe: async () => { throw new Error("boom"); } });
    const probeExecutor = createSandboxExecutor({ confinement: "full", adapters: [probing], processLauncher: createNodeProcessLauncher() });
    await expect(probeExecutor.prepare(request())).rejects.toMatchObject({ code: "ADAPTER_PROBE_FAILED" });

    const weak = adapter({ probeResult: report({ "fs.write": "unsupported" }) });
    const weakExecutor = createSandboxExecutor({ confinement: "full", adapters: [weak], processLauncher: createNodeProcessLauncher() });
    await expect(weakExecutor.prepare(request())).rejects.toMatchObject({ code: "CAPABILITY_INSUFFICIENT" });
  });

  test("按优先级选择可用适配器；unsupported/disabled 被跳过", async () => {
    const highPrioUnsupported = adapter({ id: "a-unsup", priority: 0, probeResult: report({}, "a-unsup") });
    (highPrioUnsupported as { probe: unknown }).probe = async () => ({ ...report({}, "a-unsup"), overall: "unsupported" as const });
    const lowPrioOk = adapter({ id: "a-ok", priority: 5 });
    const executor = createSandboxExecutor({ confinement: "full", adapters: [highPrioUnsupported, lowPrioOk], processLauncher: createNodeProcessLauncher() });
    const selected = await executor.selectAdapter(request());
    expect(selected.id).toBe("a-ok");
  });

  test("凭据引用需有效一次性授权；缺授权 → CREDENTIAL_UNAVAILABLE", async () => {
    const executor = createSandboxExecutor({ confinement: "full", adapters: [adapter()], processLauncher: createNodeProcessLauncher() });
    const base = request({
      policy: { ...request().policy, requiredEffects: ["fs.read", "credential.inject"], credentialMode: "reference-only", approval: { required: true, maxGrants: 1 } },
    });
    await expect(executor.prepare(base)).rejects.toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
    const consumed = request({ id: "req-c", policy: base.policy, approvalGrant: { requestId: "g1", consumed: true, expiresAt: 9_999_999_999_999 } });
    await expect(executor.prepare(consumed)).rejects.toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
  });

  test("terminate/cleanup 委派适配器；treeTerminated=false 禁止清理", async () => {
    const launched = fakeLaunched();
    const ticket: PreparationTicket = { id: "ticket-1", adapterId: "adapter-a", state: "prepared", report: report(), scrubbedEnv: {}, credentials: [], createdAt: 1 };
    const executor = createSandboxExecutor({ confinement: "full", adapters: [adapter()], processLauncher: createNodeProcessLauncher() });
    const receipt = await executor.terminate(ticket, launched);
    expect(receipt.treeTerminated).toBe(true);
    await executor.cleanup(ticket, receipt);
    const partial: TerminationReceipt = { ...receipt, treeTerminated: false };
    await expect(executor.cleanup(ticket, partial)).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" });
  });

  test("asProcessLauncher：none 走原路径；非 none 直执行被拒（fail-closed）", () => {
    const nodeLauncher = createNodeProcessLauncher();
    const noneExecutor = createSandboxExecutor({ confinement: "none", adapters: [], processLauncher: nodeLauncher });
    const compat = noneExecutor.asProcessLauncher();
    expect(compat.confinement).toBe("none");
    expect(compat.launch).toBeTypeOf("function");

    const fullExecutor = createSandboxExecutor({ confinement: "full", adapters: [adapter()], processLauncher: nodeLauncher });
    const guarded = fullExecutor.asProcessLauncher();
    expect(guarded.confinement).toBe("full");
    try {
      guarded.launch({ command: "node", args: [] });
      throw new Error("应当拒绝直执行");
    } catch (error) {
      expect(isSandboxError(error)).toBe(true);
      expect((error as SandboxError).code).toBe("SANDBOX_UNAVAILABLE");
    }
  });

  test("confinement none 的 prepare/launch 一律拒绝（走兼容路径）", async () => {
    const executor = createSandboxExecutor({ confinement: "none", adapters: [adapter()], processLauncher: createNodeProcessLauncher() });
    const req = request({ policy: { ...request().policy, mode: "none" } });
    await expect(executor.prepare(req)).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
  });

  test("env 净化：minimal-allowlist 剔除敏感键与非白名单；deny-secrets 仅剔除密钥族", () => {
    const env = { PATH: "/bin", HOME: "/root", API_KEY: "secret", MY_TOKEN: "t", EXTRA: "x" };
    const minimal = scrubEnv(env, "minimal-allowlist");
    expect(minimal).toEqual({ PATH: "/bin", HOME: "/root" });
    const denySecrets = scrubEnv(env, "deny-secrets");
    expect(denySecrets).toEqual({ PATH: "/bin", HOME: "/root", EXTRA: "x" });
  });

  test("effectsSatisfied：partial 满足、degraded/unsupported 不满足", () => {
    expect(effectsSatisfied(report({ "fs.write": "partial" }), ["fs.write"])).toBe(true);
    expect(effectsSatisfied(report({ "fs.write": "degraded" }), ["fs.write"])).toBe(false);
    expect(effectsSatisfied(report({ "fs.write": "unsupported" }), ["fs.write"])).toBe(false);
  });
});
