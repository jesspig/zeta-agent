import { describe, expect, test } from "bun:test";
import {
  createDnsGate,
  createEgressGateway,
  createEgressPolicy,
  type EgressEnforcer,
} from "./egress";
import {
  createPlatformEgressEnforcer,
  reportEgressLayers,
  type PlatformRunResult,
} from "./egress-enforcer";

/**
 * T-16 / AC-16：无 allow 规则即拒绝；平台规则应用失败不降级放行；
 * 三层能力独立报告（文件边界不推断为网络隔离）。
 */

describe("T-16 平台层 EgressEnforcer 生产实例", () => {
  test("无 allow 规则：任何目标 EGRESS_DENIED（默认拒绝）", () => {
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy(),
      platform: "linux",
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    expect(() => enforcer.enforce({ host: "api.example.com", port: 443 })).toThrow("EGRESS_DENIED");
  });

  test("nftables 事务：单次 nft -f - 提交 default-deny + 显式 allow 集 + DoT 封堵", () => {
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7", port: 443 }] }),
      platform: "linux",
    });
    const commands = enforcer.planRules();
    expect(commands).toHaveLength(1);
    expect(commands[0]!.argv).toEqual(["nft", "-f", "-"]);
    const script = commands[0]!.stdin ?? "";
    expect(script).toContain("policy drop");
    expect(script).toContain("add element inet zeta_egress allow_v4 { 203.0.113.7 }");
    expect(script).toContain("tcp dport 853 drop");
    expect(script).toContain("delete table inet zeta_egress");
  });

  test("平台规则应用失败（非零退出）：抛 EGRESS_ENFORCER_FAILED 并 quiesce，不降级放行", () => {
    const calls: string[] = [];
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7", port: 443 }] }),
      platform: "linux",
      run: (argv) => {
        calls.push(argv.join(" "));
        return { status: 1, stdout: "", stderr: "Operation not permitted" } as PlatformRunResult;
      },
    });
    expect(() => enforcer.enforce({ host: "203.0.113.7", port: 443 })).toThrow("EGRESS_ENFORCER_FAILED");
    expect(enforcer.lastApply()).toBe("unknown");
    expect(enforcer.report().capability).toBe("degraded");
    // quiesce：即使后续目标在 allow 内也一律拒绝（旧许可不得在失败窗口内发布）。
    expect(() => enforcer.enforce({ host: "203.0.113.7", port: 443 })).toThrow("EGRESS_ENFORCER_QUIESCED");
    expect(calls.length).toBeGreaterThanOrEqual(1);
  });

  test("stderr 非空按 Unknown 保守处理（命令成功也不放行）", () => {
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7" }] }),
      platform: "linux",
      run: () => ({ status: 0, stdout: "", stderr: "warning: something odd" }),
    });
    expect(() => enforcer.enforce({ host: "203.0.113.7", port: 443 })).toThrow("EGRESS_ENFORCER_FAILED");
    expect(enforcer.lastApply()).toBe("unknown");
  });

  test("missing-table 兜底：delete 旧行失败剔除后整体重试一次即提交", () => {
    const runs: string[] = [];
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7", port: 443 }] }),
      platform: "linux",
      run: (_argv, input) => {
        runs.push(input ?? "");
        if (input?.startsWith("delete table inet zeta_egress")) {
          return { status: 1, stdout: "", stderr: "Error: no such table" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    enforcer.enforce({ host: "203.0.113.7", port: 443 });
    expect(enforcer.lastApply()).toBe("committed");
    expect(enforcer.report().capability).toBe("active");
    expect(runs).toHaveLength(2);
    expect(runs[1]!.startsWith("add table")).toBe(true);
  });

  test("readback 不一致：命令成功仍按 Unknown 处理并 quiesce", () => {
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7" }] }),
      platform: "linux",
      run: () => ({ status: 0, stdout: "", stderr: "" }),
      readback: () => "table ip empty_here",
    });
    expect(() => enforcer.enforce({ host: "203.0.113.7", port: 443 })).toThrow("EGRESS_ENFORCER_FAILED");
    expect(enforcer.report().capability).toBe("degraded");
  });

  test("Windows 平台如实 partial：WFP 需原生 addon，不冒充平台层 active", () => {
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7" }] }),
      platform: "win32",
    });
    expect(enforcer.report().capability).toBe("partial");
    expect(enforcer.report().reason).toContain("不冒充");
    expect(enforcer.planRules()).toEqual([]);
    // 未装配执行器 → enforce fail-closed，绝不假装放行。
    expect(() => enforcer.enforce({ host: "203.0.113.7", port: 443 })).toThrow("EGRESS_ENFORCER_UNAVAILABLE");
  });

  test("策略变更后 enforce 重新应用（签名失配触发 apply）", () => {
    let applied = 0;
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.7" }] }),
      platform: "linux",
      run: () => {
        applied += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    enforcer.enforce({ host: "203.0.113.7", port: 443 });
    enforcer.enforce({ host: "203.0.113.7", port: 443 });
    expect(applied).toBe(1); // 签名一致不重复应用
  });

  test("macOS pf：anchor 整载命令生成（default block + DoT block + 显式 pass）", () => {
    const enforcer = createPlatformEgressEnforcer({
      policy: createEgressPolicy({ allow: [{ host: "203.0.113.9", port: 443 }] }),
      platform: "darwin",
    });
    const commands = enforcer.planRules();
    expect(commands[0]!.argv).toEqual(["pfctl", "-f", "-"]);
    const script = commands[0]!.stdin ?? "";
    expect(script).toContain("block return out all");
    expect(script).toContain("block return out proto tcp to any port 853");
    expect(script).toContain("pass out inet proto tcp to 203.0.113.9 port 443");
  });

  test("gateway 挂平台 enforcer：逐跳审计记录放行与拒绝", async () => {
    const policy = createEgressPolicy({ allow: [{ host: "api.example.com", port: 443 }] });
    const platformEnforcer = createPlatformEgressEnforcer({
      policy,
      platform: "linux",
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    const enforcers: EgressEnforcer[] = [platformEnforcer];
    const hops: string[] = [];
    const gateway = createEgressGateway({
      policy,
      fetch: (async () => new Response("ok")) as unknown as typeof fetch,
      enforcers,
      onHop: (record) => hops.push(`${record.host}:${record.port}:${record.decision}`),
    });
    await gateway.fetch("https://api.example.com/v1");
    expect(hops).toEqual(["api.example.com:443:allowed"]);

    let denied = "";
    try {
      await gateway.fetch("https://evil.example.com/x");
    } catch (error) {
      denied = (error as Error).message;
    }
    expect(denied).toContain("EGRESS_DENIED");
    expect(hops.at(-1)).toBe("evil.example.com:443:denied");
  });

  test("三层能力报告独立：文件边界不推断为网络隔离", () => {
    const platformReport = createPlatformEgressEnforcer({
      policy: createEgressPolicy(),
      platform: "win32",
    }).report();
    const layers = reportEgressLayers(true, platformReport, true);
    expect(layers.map((item) => item.layer)).toEqual(["dns", "platform", "l7"]);
    expect(layers.find((item) => item.layer === "dns")?.capability).toBe("active");
    expect(layers.find((item) => item.layer === "l7")?.capability).toBe("active");
    // 平台层 partial 不被其他层的 active 掩盖，也不把 fs 边界算作网络证据。
    expect(layers.find((item) => item.layer === "platform")?.capability).toBe("partial");
    const networkEvidence = layers.map((item) => item.evidence).join(" ");
    expect(networkEvidence).not.toContain("fs.read");
    expect(networkEvidence).not.toContain("fs.write");
  });

  test("DNS gate 与平台层协同：denyAlways 优先于 allow（两层口径一致）", async () => {
    const policy = createEgressPolicy({
      allow: [{ host: "169.254.169.254" }],
      denyAlways: [{ host: "169.254.169.254" }],
    });
    const gate = createDnsGate(policy, (host) => host);
    await expect(gate.lookup("169.254.169.254")).rejects.toThrow("DNS_DENIED");
    const enforcer = createPlatformEgressEnforcer({
      policy,
      platform: "linux",
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    expect(() => enforcer.enforce({ host: "169.254.169.254", port: 443 })).toThrow("EGRESS_DENIED");
  });
});
