import { expect, test } from "bun:test";
import {
  checkReleaseAges,
  evaluatePerf,
  summarizeReport,
  type GateResult,
  type PerfBudget,
  type PerfMetrics,
  type QualityReport,
} from "../lib/quality-gates";

const ITERATIONS = 64;
const METRICS = ["firstFrameMs", "effectMs", "reloadMs", "guardWaitMs", "longSessionMs", "memBytes", "tokenCost"] as const;

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/** 随机化属性用例：预算边界上每个被收紧的指标必须且只能单独失败。 */
test("property: evaluatePerf 收紧任一预算项只让该项失败", () => {
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    const metrics: PerfMetrics = {
      firstFrameMs: randomInt(2, 1000),
      effectMs: randomInt(2, 1000),
      reloadMs: randomInt(2, 1000),
      guardWaitMs: randomInt(2, 1000),
      longSessionMs: randomInt(2, 1000),
      memBytes: randomInt(2, 1_000_000),
      tokenCost: randomInt(2, 1000),
    };
    const margin = randomInt(1, 100);
    const budget: PerfBudget = {
      maxFirstFrameMs: metrics.firstFrameMs + margin,
      maxEffectMs: metrics.effectMs + margin,
      maxReloadMs: metrics.reloadMs + margin,
      maxGuardWaitMs: metrics.guardWaitMs + margin,
      maxLongSessionMs: metrics.longSessionMs + margin,
      maxMemBytes: metrics.memBytes + margin,
      maxTokenCost: metrics.tokenCost + margin,
    };
    expect(evaluatePerf(metrics, budget).every((item) => item.ok)).toBe(true);

    const pivot = METRICS[randomInt(0, METRICS.length - 1)]!;
    const tightened = { ...budget, [`max${pivot[0]!.toUpperCase()}${pivot.slice(1)}`]: metrics[pivot] - 1 };
    const failed = evaluatePerf(metrics, tightened).filter((item) => !item.ok).map((item) => item.name);
    expect(failed).toEqual([pivot]);
  }
});

/** 随机化属性用例：发布时间的阈值判定与 skipped 计数不混写。 */
test("property: checkReleaseAges 对随机发布时间严格按窗口判定", () => {
  const now = new Date("2026-11-25T00:00:00.000Z");
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    const minDays = randomInt(1, 60);
    const ageDays = randomInt(0, 90);
    const unknownCount = randomInt(0, 4);
    const inputs = [
      { name: "p", version: "1.0.0", publishedAt: new Date(now.getTime() - ageDays * 86400000).toISOString() },
      ...Array.from({ length: unknownCount }, (_, index) => ({
        name: `u${index}`,
        version: "1.0.0",
        publishedAt: null,
      })),
    ];
    const result = checkReleaseAges(inputs, now, minDays);
    expect(result.checked).toBe(1);
    expect(result.skipped).toBe(unknownCount);
    expect(result.tooNew.length).toBe(ageDays < minDays ? 1 : 0);
    expect(result.minDays).toBe(minDays);
  }
});

/** 随机化属性用例：汇总计数与按类别计数必须等于逐门计数的结果。 */
test("property: summarizeReport 的随机门分布守恒", () => {
  const statuses: GateResult["status"][] = ["pass", "fail", "skipped", "unverified"];
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    const gates: GateResult[] = Array.from({ length: randomInt(1, 40) }, (_, index) => {
      const status = statuses[randomInt(0, statuses.length - 1)]!;
      return {
        id: `g${index}`,
        category: "tests",
        name: `g${index}`,
        status,
        scope: "local",
        detail: "detail",
        evidence: [],
      };
    });
    const report: QualityReport = {
      schema: 1,
      generatedAt: "2026-11-25T00:00:00.000Z",
      environment: { platform: "win32", arch: "x64", bun: "1.4.2" },
      gates,
    };
    const summary = summarizeReport(report);
    expect(summary.total).toBe(gates.length);
    expect(summary.pass + summary.fail + summary.skipped + summary.unverified).toBe(gates.length);
    expect(summary.byCategory.tests.pass).toBe(gates.filter((gate) => gate.status === "pass").length);
    expect(summary.byCategory.tests.fail).toBe(gates.filter((gate) => gate.status === "fail").length);
    expect(summary.byCategory.tests.skipped).toBe(gates.filter((gate) => gate.status === "skipped").length);
    expect(summary.byCategory.tests.unverified).toBe(gates.filter((gate) => gate.status === "unverified").length);
  }
});
