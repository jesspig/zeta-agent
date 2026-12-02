import { describe, expect, test } from "bun:test";
import { createCapabilityReport } from "@zeta-agent/capabilities/probe";
import type { Capabilities, OperationCapabilityReport } from "@zeta-agent/security";
import { projectCapabilities } from "./assembly/capability-probes";
import type { AssemblyProfile } from "./assembly/builtins";
import { reportsFromBackend } from "./assembly/profile";
import { createAgent } from "./facade";

const CAPS: Capabilities = {
  isolation: "unsupported",
  seccomp: "unsupported",
  fsConfinement: "active",
  auditSink: "unsupported",
  egressDefaultDeny: "unsupported",
};
const OPS: OperationCapabilityReport = {
  operations: {
    "file.read": "active",
    "file.list": "active",
    "file.write": "active",
    "file.applyPatch": "active",
    "shell.start": "unsupported",
    "session.open": "unsupported",
    cleanup: "unsupported",
  },
};

function makeReports(profile: AssemblyProfile = "local-full") {
  return reportsFromBackend(CAPS, OPS, { profile });
}

describe("能力报告注入与统一可见性", () => {
  test("createAgent 同步消费同一份报告；profile 声明不单独产生状态", () => {
    const injected = {
      ...makeReports("local-full"),
      "profile:local-full": createCapabilityReport("degraded", "探测到降级后端", [{ source: "probe", detail: "degraded", ok: false }], 9),
    };
    const agent = createAgent({ assemblyProfile: "local-full", capabilityReports: injected });
    expect(agent.capabilityReports).toBe(injected);
    expect(agent.capabilityDiagnostics.find((item) => item.id === "profile:local-full")?.state).toBe("degraded");
    expect(agent.capabilityDiagnostics.every((item) => (item.evidence?.length ?? 0) > 0)).toBe(true);
  });

  test("capabilities() 与 activeToolNames 都从报告投影，报告升级后可见性同步变化", async () => {
    const reports = {
      ...makeReports(),
      "tool:bash": createCapabilityReport("partial", "只观察到部分事实", [{ source: "probe", detail: "partial", ok: true }], 10),
    };
    const agent = createAgent({ capabilityReports: reports });
    expect(agent.api.capabilities()).toEqual(projectCapabilities(reports, CAPS));
    expect(agent.api.capabilities().fsConfinement).toBe("active");
    expect(agent.activeToolNames).toContain("read");
    expect(agent.activeToolNames).not.toContain("bash");

    const upgraded = {
      ...reports,
      "tool:bash": createCapabilityReport("active", "真实子进程验证通过", [{ source: "child-process", detail: "exit=0", ok: true }], 11),
    };
    const upgradedAgent = createAgent({ capabilityReports: upgraded });
    expect(upgradedAgent.activeToolNames).toContain("bash");
    await agent.dispose();
    await upgradedAgent.dispose();
  });
});
