import { describe, expect, test } from "bun:test";
import { statSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  COST_MODEL,
  createContextCostMetrics,
  createDevToolsRegistry,
  createLatencyMetrics,
  createSloMetrics,
  createTimeToFirstDraw,
  dumpSnapshot,
  percentile99,
  runtimeStatus,
  type DumpSnapshot,
} from "./metrics";

/**
 * T-30 / AC-30：metric 可导出；SLO 错误率可计算；HUD 可渲染。
 */

describe("T-30 SLO/metric/HUD", () => {
  test("SLO 错误率：affectStability 错误喂指标，比例可计算", () => {
    const slo = createSloMetrics();
    expect(slo.errorRate()).toBe(0);
    slo.record("EGRESS_DENIED", false);
    slo.record("PROVIDER_INTERNAL", true);
    slo.record("TOOL_DEFECT", true);
    expect(slo.snapshot()).toEqual({ total: 3, stabilityErrors: 2, errorRate: 2 / 3 });
  });

  test("四类延迟 + p99 导出（effect/hook/reload/tool）", () => {
    const m = createLatencyMetrics();
    for (const kind of ["effect.dispatch", "hook.compile", "reload", "tool.duration"] as const) {
      for (let i = 1; i <= 100; i += 1) m.observe(kind, i);
    }
    const snap = m.snapshot();
    expect(Object.keys(snap)).toHaveLength(4);
    expect(snap["effect.dispatch"]?.p99).toBe(99); // ceil(0.99*100)-1 = 98 → 值 99
    expect(snap["tool.duration"]?.count).toBe(100);
    m.observe("effect.dispatch", -1); // 非法样本忽略
    expect(m.snapshot()["effect.dispatch"]?.count).toBe(100);
    expect(percentile99([])).toBe(0);
  });

  test("上下文成本旁路 metric：四字段 + 估算模型标注（不进 Σ）", () => {
    const cost = createContextCostMetrics();
    cost.observe(64_000, 256_000, 3);
    const snap = cost.snapshot();
    expect(snap.liveContextTokens).toBe(64_000);
    expect(snap.peakContextTokens).toBe(256_000);
    expect(snap.compactionCount).toBe(3);
    expect(snap.estimatedOptimizedCost).toBeGreaterThan(0);
    expect(snap.model).toContain("估算模型，非实测账单");
    expect(COST_MODEL.pricePerMillion).toEqual({ opus: 25, gpt: 20 });
  });

  test("runtimeStatus 阈值：100ms high / 20ms medium / 低 low", () => {
    expect(runtimeStatus(120)).toBe("high");
    expect(runtimeStatus(100)).toBe("high");
    expect(runtimeStatus(50)).toBe("medium");
    expect(runtimeStatus(20)).toBe("medium");
    expect(runtimeStatus(5)).toBe("low");
  });

  test("TimeToFirstDraw 单调计时（首次 mark 后不再变）", () => {
    let t = 0;
    const ttfd = createTimeToFirstDraw(() => (t += 10));
    expect(ttfd.value()).toBeUndefined();
    ttfd.markDraw();
    expect(ttfd.value()).toBe(10);
    ttfd.markDraw();
    expect(ttfd.value()).toBe(10);
  });

  test("dump() 导出 0600 临时文件 + DevTools 注册表", () => {
    const hud: DumpSnapshot = {
      hud: {
        latency: {},
        cost: createContextCostMetrics().snapshot(),
        slo: createSloMetrics().snapshot(),
        status: "low",
      },
    };
    const path = dumpSnapshot(hud);
    try {
      expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ hud: { status: "low" } });
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dirname(path), { recursive: true, force: true });
    }

    const registry = createDevToolsRegistry();
    const panel = registry.register("slo", "SLO 面板");
    panel.set("errorRate", "0.01");
    expect(registry.get("slo")?.entries()).toEqual({ errorRate: "0.01" });
    expect(registry.register("slo", "改名")).toBe(panel); // 幂等
  });
});
