import { describe, expect, test } from "bun:test";
import type { AgentRuntimeLike } from "@zeta-agent/deploy";
import { createProbeHandle, handleProbeFrame, PROBE_NAMES } from "./probes";

function runtime(kind: string): AgentRuntimeLike {
  return {
    target: "linux-x64",
    rootFiber: { state: { kind } } as AgentRuntimeLike["rootFiber"],
    profile: "local-safe",
    manifest: { profile: "local-safe", tools: ["read"] },
    protocol: { session: { id: "rpc-probe" } },
  };
}

describe("T-20 --rpc 运行探针帧", () => {
  test("四种探针都返回真实值，而不是静态占位", () => {
    const handle = createProbeHandle(runtime("ACTIVE"), { target: "linux-x64" });
    for (const probe of PROBE_NAMES) {
      const line = JSON.stringify({ type: "probe", probe });
      const result = handleProbeFrame(handle, line);
      expect(result).toBeDefined();
      const frame = JSON.parse(result!);
      expect(frame.type).toBe("probe.result");
      expect(frame.probe).toBe(probe);
      if (probe === "configDigest") expect(frame.value).toMatch(/^[0-9a-f]{64}$/);
      else if (probe === "capability") {
        const reports = Object.values(frame.value) as Array<{ evidence: unknown[] }>;
        expect(reports.length).toBeGreaterThan(0);
        expect(reports.every((item) => item.evidence.length > 0)).toBe(true);
      } else expect(frame.value).toBe(true);
    }
    handle.stop();
    const dead = JSON.parse(handleProbeFrame(handle, JSON.stringify({ type: "probe", probe: "liveness" }))!);
    expect(dead.value).toBe(false);
  });

  test("capability 探针按能力返回报告，sandbox 不声明高级状态", () => {
    const handle = createProbeHandle(runtime("ACTIVE"), { target: "linux-x64" });
    const frame = JSON.parse(handleProbeFrame(handle, JSON.stringify({ type: "probe", probe: "capability", capability: "sandbox" }))!);
    expect(frame.value.state).toBe("unsupported");
    expect(frame.value.evidence.length).toBeGreaterThan(0);
    const unknown = JSON.parse(handleProbeFrame(handle, JSON.stringify({ type: "probe", probe: "capability", capability: "not-installed" }))!);
    expect(unknown.value.state).toBe("unsupported");
    expect(unknown.value.evidence.length).toBeGreaterThan(0);
    handle.stop();
  });

  test("非探针帧与未知探针不会伪装成控制协议结果", () => {
    const handle = createProbeHandle(runtime("ACTIVE"), { target: "linux-x64" });
    expect(handleProbeFrame(handle, JSON.stringify({ type: "control", action: "prompt", text: "hi" }))).toBeUndefined();
    expect(handleProbeFrame(handle, "not-json")).toBeUndefined();
    const unknown = JSON.parse(handleProbeFrame(handle, JSON.stringify({ type: "probe", probe: "unknown" }))!);
    expect(unknown.error).toBe("UNKNOWN_PROBE");
    handle.stop();
  });
});
