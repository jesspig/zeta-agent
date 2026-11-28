import { describe, expect, test } from "bun:test";
import { createBudgetGuard, validateBudgets } from "./budgets";

/**
 * T-37 / AC-37：越界抛错；grader 信息零泄漏。
 */

describe("T-37 双重预算与 grader 隔离", () => {
  test("预算校验：正整数，非法值显式拒绝", () => {
    expect(validateBudgets({ maxAttempts: 3, maxCycles: 5 })).toEqual({ maxAttempts: 3, maxCycles: 5 });
    expect(() => validateBudgets({ maxAttempts: 0 })).toThrow(/INVALID_BUDGET/);
    expect(() => validateBudgets({ maxCycles: -1 })).toThrow(/INVALID_BUDGET/);
    expect(() => validateBudgets({ maxAttempts: 1.5 })).toThrow(/INVALID_BUDGET/);
    expect(validateBudgets(undefined)).toBeUndefined(); // 无预算即无限（显式 opt-in 才限）
  });

  test("每轮 maxAttempts 越界抛错并留审计，终态 exhausted", () => {
    const guard = createBudgetGuard({ maxAttempts: 2, maxCycles: 5 });
    guard.nextAttempt();
    guard.nextAttempt();
    expect(() => guard.nextAttempt()).toThrow(/BUDGET_EXHAUSTED.*maxAttempts/);
    expect(guard.state().exhausted).toBe(true);
    expect(guard.state().audit.some((a) => a.kind === "attempt-exceeded")).toBe(true);
    expect(guard.state().audit.some((a) => a.kind === "exhausted")).toBe(true);
  });

  test("全局 maxCycles 越界抛错；新轮重置 attempt 计数（双重预算独立）", () => {
    const guard = createBudgetGuard({ maxAttempts: 2, maxCycles: 2 });
    guard.nextAttempt(); // cycle1 attempt1
    guard.nextCycle();  // cycle1 done, attempt reset
    guard.nextAttempt(); // cycle2 attempt1
    guard.nextCycle();  // cycle2 done
    expect(() => guard.nextCycle()).toThrow(/BUDGET_EXHAUSTED.*maxCycles/);
    expect(guard.state().audit.some((a) => a.kind === "cycle-exceeded")).toBe(true);
  });

  test("grader verdict 命中即抛（NAME/CONTENT），改进候选原样返回（零泄漏）", () => {
    const guard = createBudgetGuard();
    const candidate = { code: "const improved = 1;" };
    // 未命中：候选原样
    expect(guard.assertCleanCandidate(candidate, { "notes.md": "clean" })).toBe(candidate);
    // 文件名命中
    expect(() => guard.assertCleanCandidate(candidate, { "verdict.md": "anything" })).toThrow(/NAME/);
    // 内容命中 grader 家族 marker
    expect(() => guard.assertCleanCandidate(candidate, { "notes.md": "graderScore=0.9" })).toThrow(/LEAKAGE_TRIPWIRE/);
    // 命中不改变候选（纯校验）
    expect(candidate.code).toBe("const improved = 1;");
  });

  test("审计记录为只读投影（外部不可改），时间存在", () => {
    const guard = createBudgetGuard({ maxAttempts: 1 });
    guard.nextAttempt();
    expect(() => guard.nextAttempt()).toThrow();
    const audit = guard.state().audit;
    expect(Object.isFrozen(audit)).toBe(true);
    expect(audit.every((a) => typeof a.ts === "number")).toBe(true);
  });
});
