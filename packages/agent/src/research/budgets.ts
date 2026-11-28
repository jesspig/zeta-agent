/**
 * 双重预算与 grader 隔离（T-37 / IF-23）。
 *
 * - 每轮 maxAttempts + 全局 maxCycles 双重预算：任一越界即抛错（不无限递归），
 *   预算耗尽进入终态并留审计记录（可查询、不静默）。
 * - grader/rubric/score/tripwire 命中即抛错，且不改变改进候选（纯校验，不改状态）。
 *   复用 experience.ts 的 GRADER_VERDICT_MARKERS/assertNoGraderVerdicts（单一事实源）。
 */
import { assertNoGraderVerdicts } from "./experience";

export interface ResearchBudgets {
  readonly maxAttempts: number;
  readonly maxCycles: number;
}

export interface BudgetState {
  readonly attempt: number;
  readonly cycle: number;
  /** 预算耗尽终态（只读投影）。 */
  readonly exhausted: boolean;
  /** 审计记录（每次越界/耗尽留痕）。 */
  readonly audit: readonly BudgetAuditRecord[];
}

export interface BudgetAuditRecord {
  readonly ts: number;
  readonly kind: "attempt-exceeded" | "cycle-exceeded" | "exhausted";
  readonly detail: string;
}

/** 校验预算配置：必须正整数；maxAttempts/maxCycles 缺省即无预算（显式 opt-in 才限）。 */
export function validateBudgets(budgets: Partial<ResearchBudgets> | undefined): ResearchBudgets | undefined {
  if (budgets === undefined) return undefined;
  const { maxAttempts, maxCycles } = budgets;
  for (const [name, value] of [["maxAttempts", maxAttempts], ["maxCycles", maxCycles]] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      throw new Error(`INVALID_BUDGET: ${name} 必须为正整数（收到 ${String(value)}）`);
    }
  }
  return {
    maxAttempts: maxAttempts ?? Number.POSITIVE_INFINITY,
    maxCycles: maxCycles ?? Number.POSITIVE_INFINITY,
  };
}

export interface BudgetGuard {
  /** 进入下一 attempt（同轮内重试）；越界抛错并留审计。 */
  nextAttempt(): BudgetState;
  /** 进入下一 cycle（跨轮）；越界抛错并留审计。 */
  nextCycle(): BudgetState;
  /** 当前状态（只读投影）。 */
  state(): BudgetState;
  /** grader verdict 命中即抛，改进候选原样返回（不改变候选）。 */
  assertCleanCandidate<T>(candidate: T, evidence: Record<string, string>): T;
}

/** 创建预算守卫：attempt/cycle 独立计数；越界抛错 + 审计，不无限递归。 */
export function createBudgetGuard(budgets?: Partial<ResearchBudgets>): BudgetGuard {
  const limits = validateBudgets(budgets);
  let attempt = 0;
  let cycle = 0;
  let exhausted = false;
  const audit: BudgetAuditRecord[] = [];
  const record = (kind: BudgetAuditRecord["kind"], detail: string): void => {
    audit.push({ ts: Date.now(), kind, detail });
  };
  const state = (): BudgetState => ({
    attempt,
    cycle,
    exhausted,
    audit: Object.freeze([...audit]),
  });
  return {
    nextAttempt() {
      attempt += 1;
      if (limits !== undefined && attempt > limits.maxAttempts) {
        exhausted = true;
        record("attempt-exceeded", `attempt=${attempt} > maxAttempts=${limits.maxAttempts}`);
        record("exhausted", "maxAttempts 耗尽，进入终态");
        throw new Error(`BUDGET_EXHAUSTED: maxAttempts=${limits.maxAttempts}`);
      }
      return state();
    },
    nextCycle() {
      cycle += 1;
      attempt = 0; // 新轮重置 attempt 计数
      if (limits !== undefined && cycle > limits.maxCycles) {
        exhausted = true;
        record("cycle-exceeded", `cycle=${cycle} > maxCycles=${limits.maxCycles}`);
        record("exhausted", "maxCycles 耗尽，进入终态");
        throw new Error(`BUDGET_EXHAUSTED: maxCycles=${limits.maxCycles}`);
      }
      return state();
    },
    state,
    assertCleanCandidate(candidate, evidence) {
      // 纯校验：tripwire 命中抛错，不修改 candidate（改进候选零泄漏 grader 信息）。
      assertNoGraderVerdicts(evidence);
      return candidate;
    },
  };
}
