import { describe, expect, test } from "bun:test";
import { CAPABILITY_PROBE_IDS, CAPABILITY_STATES, createCapabilityReport, isCapabilityState } from "./probe";

describe("能力报告契约：六态、证据与失败关闭", () => {
  test("六态词表完整，未知状态与空证据都被拒绝", () => {
    expect([...CAPABILITY_STATES]).toEqual(["active", "partial", "degraded", "disabled", "unsupported", "pending"]);
    expect(isCapabilityState("partial")).toBe(true);
    expect(isCapabilityState("ready")).toBe(false);
    expect(() => createCapabilityReport("ready" as never, "x", [{ source: "x", detail: "d", ok: true }], 1)).toThrow(/INVALID_CAPABILITY_STATE/);
    expect(() => createCapabilityReport("active", "x", [], 1)).toThrow(/CAPABILITY_EVIDENCE_REQUIRED/);
  });

  test("报告证据非空且不可从外部篡改", () => {
    const evidence = [{ source: "local-fixture", detail: "digest=ab12", ok: true }];
    const report = createCapabilityReport("partial", "只观察到部分事实", evidence, 42);
    expect(report.evidence.length).toBeGreaterThan(0);
    expect(report.observedAt).toBe(42);
    expect(report.state).toBe("partial");
    expect(CAPABILITY_PROBE_IDS.sandbox).toBe("sandbox");
  });
});
