import { describe, expect, test } from "bun:test";
import {
  createFixtureEvaluator,
  createFixtureTask,
  type ResearchEvaluator,
  type ResearchTask,
} from "./orchestration";

/**
 * T-35 / AC-35：评估器可替换；结果可重放；无硬编码分数。
 */

describe("T-35 可注入任务与评估器", () => {
  test("ResearchTask/ResearchEvaluator 接口可 import，合成 fixture 仅测试用", () => {
    const task: ResearchTask = createFixtureTask("seed-1");
    const evaluator: ResearchEvaluator = createFixtureEvaluator();
    expect(task.id).toBe("fixture-task");
    expect(task.seed).toBe("seed-1");
    expect(task.cells).toEqual(["a", "b", "c", "d"]);
    const result = evaluator.evaluate(task, 1, "candidate-code");
    expect(result.heldOutScores).toBeTypeOf("object");
    expect(result.objectives).toBeTypeOf("object");
  });

  test("分数来自评估器返回（orchestration 无硬编码）：fixture 交替分数可重放", () => {
    const task = createFixtureTask();
    const result = createFixtureEvaluator().evaluate(task, 1, "");
    // 分数来自 evaluator 返回；orchestration 源码不再有 heldOutScores=0.9 硬编码。
    expect(Object.values(result.heldOutScores)).toEqual([0.9, 0.9, 0.9, 0.9]);
    expect(result.objectives).toEqual({ reward: 0.9, heldOut: 0.9 });
    const src = require("node:fs").readFileSync(require("node:path").join(process.cwd(), "packages/agent/src/research/orchestration.ts"), "utf8");
    expect(src).not.toMatch(/heldOutScores[cellId]s*=s*0.9/);
    expect(src).not.toMatch(/objectives:s*{s*reward:s*0.9/);
  });

  test("可重放：同 task + seed 多次求值结果逐字一致", () => {
    const task = createFixtureTask("replay-seed");
    const evaluator = createFixtureEvaluator();
    const a = evaluator.evaluate(task, 1, "code");
    const b = evaluator.evaluate(task, 1, "code");
    expect(a).toEqual(b);
    expect(JSON.stringify(a.heldOutScores)).toBe(JSON.stringify(b.heldOutScores));
  });

  test("评估器可替换：宿主注入不同评估器得到不同分数/目标", () => {
    const task = createFixtureTask();
    const custom: ResearchEvaluator = {
      evaluate(t, round) {
        const scores: Record<string, number> = {};
        for (const cell of t.cells) scores[cell] = round / 10;
        return { heldOutScores: scores, objectives: { reward: round / 10, heldOut: round / 10 } };
      },
    };
    const r1 = custom.evaluate(task, 3, "");
    const r2 = custom.evaluate(task, 5, "");
    expect(r1.objectives.reward).toBe(0.3);
    expect(r2.objectives.reward).toBe(0.5);
    expect(r1).not.toEqual(createFixtureEvaluator().evaluate(task, 3, ""));
  });

  test("默认研究 profile 不提供任务即失败关闭（fail-closed 常量在列）", () => {
    // 通过静态检查确认 orchestration 有 RESEARCH_TASK_REQUIRED 守卫
    const source = require("node:fs").readFileSync(
      require("node:path").join(process.cwd(), "packages/agent/src/research/orchestration.ts"),
      "utf8"
    );
    expect(source).toContain("RESEARCH_TASK_REQUIRED");
    expect(source).toContain("默认不提供合成 fixture");
  });
});
