import { describe, expect, test } from "bun:test";
import { CAPABILITY_PROBE_IDS, createCapabilityReport } from "@zeta-agent/capabilities/probe";
import { assertActiveHasCodePath, createCapabilityProber, projectCapabilities } from "./capability-probes";

const IDS = CAPABILITY_PROBE_IDS;

describe("真实能力探针：本地证据与失败关闭", () => {
  test("真实执行/子进程/临时文件/本地 fixture 均给出非空证据", () => {
    const reports = createCapabilityProber().probeAll();
    for (const id of [IDS.exec, IDS.childProcess, IDS.tempFile, IDS.fixture]) {
      const report = reports[id]!;
      expect(report.state).toBe("active");
      expect(report.evidence.length).toBeGreaterThan(0);
      expect(report.evidence.every((item) => item.detail.length > 0)).toBe(true);
      expect(typeof report.observedAt).toBe("number");
    }
  });

  test("无系统沙箱证据时 sandbox 报 unsupported，绝不升级为 partial/active", () => {
    const report = createCapabilityProber().probeCapability(IDS.sandbox);
    expect(report.state).toBe("unsupported");
    expect(report.reason).toContain("无系统级沙箱证据");
    expect(report.evidence.length).toBeGreaterThan(0);
  });

  test("active 必须有真实代码路径证据：纯声明/无证据一律失败关闭", () => {
    const declared = createCapabilityReport("active", "声明即 active", [{ source: "policy", detail: "declared", ok: true }], 7);
    expect(() => assertActiveHasCodePath(declared, "capability:isolation")).toThrow("CAPABILITY_ACTIVE_WITHOUT_CODE_PATH");
    const real = createCapabilityReport("active", "真实子进程验证", [{ source: "child-process", detail: "exit=0", ok: true }], 8);
    expect(() => assertActiveHasCodePath(real, "tool:bash")).not.toThrow();
    expect(() => projectCapabilities({ "capability:isolation": declared }, {
      isolation: "unsupported", seccomp: "unsupported", fsConfinement: "unsupported",
      auditSink: "unsupported", egressDefaultDeny: "unsupported",
    })).toThrow("CAPABILITY_ACTIVE_WITHOUT_CODE_PATH");
  });

  test("未知能力显式 unsupported 且携带证据", () => {
    const report = createCapabilityProber().probeCapability("not-installed");
    expect(report.state).toBe("unsupported");
    expect(report.evidence[0]?.source).toBe("probe-registry");
  });

  test("故障注入：进程内/子进程/临时文件失败得到 degraded", () => {
    const prober = createCapabilityProber({
      now: () => 7,
      runInProcess: () => { throw new Error("exec-broken"); },
      spawnFixture: () => { throw new Error("spawn-broken"); },
      withTempFile: () => { throw new Error("temp-broken"); },
    });
    const reports = prober.probeAll();
    for (const id of [IDS.exec, IDS.childProcess, IDS.tempFile]) {
      expect(reports[id]!.state).toBe("degraded");
      expect(reports[id]!.evidence.length).toBeGreaterThan(0);
      expect(reports[id]!.observedAt).toBe(7);
    }
  });

  test("故障注入：sandbox 探测失败同样 unsupported", () => {
    const prober = createCapabilityProber({ spawnFixture: () => { throw new Error("sandbox-broken"); } });
    const report = prober.probeCapability(IDS.sandbox);
    expect(report.state).toBe("unsupported");
    expect(report.evidence[0]?.ok).toBe(false);
  });

  test("故障注入：fixture 缺失得到 unsupported，子进程错误标记得到 degraded", async () => {
    const missing = createCapabilityProber({ readFixture: () => { throw new Error("fixture-missing"); } });
    expect(missing.probeCapability(IDS.fixture).state).toBe("unsupported");
    expect(missing.probeCapability(IDS.fixture).evidence.length).toBeGreaterThan(0);
    const wrong = createCapabilityProber({ spawnFixture: () => ({ status: 0, stdout: JSON.stringify({ token: "wrong" }) }) });
    expect(wrong.probeCapability(IDS.childProcess).state).toBe("degraded");
    await Promise.resolve();
  });
});