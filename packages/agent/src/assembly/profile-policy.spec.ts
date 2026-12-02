import { describe, expect, test } from "bun:test";
import { createCapabilityReport } from "@zeta-agent/capabilities/probe";
import { diagnoseProfilePolicy, PROFILE_POLICY } from "./profile-policy";

describe("profile 声明不再单独产生状态", () => {
  test("只有声明而没有报告时诊断是 pending", () => {
    expect(PROFILE_POLICY["local-full"]!.shell).toBe(true);
    const [diagnostic] = diagnoseProfilePolicy("local-full");
    expect(diagnostic?.state).toBe("pending");
    expect(diagnostic?.reason).toContain("声明未探测");
    expect(diagnostic?.evidence?.length ?? 0).toBeGreaterThan(0);
  });

  test("诊断状态只随报告折叠，不随声明字面量变化", () => {
    const degraded = createCapabilityReport("degraded", "后端降级", [{ source: "probe", detail: "x", ok: false }], 9);
    const fromReport = diagnoseProfilePolicy("daemon", { "profile:daemon": degraded });
    expect(fromReport[0]?.state).toBe("degraded");
    expect(fromReport[0]?.evidence?.[0]?.source).toBe("probe");
    const partial = createCapabilityReport("partial", "仅部分可观察", [{ source: "probe", detail: "y", ok: true }], 10);
    expect(diagnoseProfilePolicy("local-safe", { "profile:local-safe": partial })[0]?.state).toBe("partial");
  });
});
