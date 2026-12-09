export type PermissionBehavior = "ALLOW" | "DENY" | "ASK" | "PASSTHROUGH";

export const PERMISSION_BEHAVIORS = ["ALLOW", "DENY", "ASK", "PASSTHROUGH"] as const satisfies readonly PermissionBehavior[];

export interface PermissionVerdict {
  readonly behavior: PermissionBehavior;
  readonly reason?: string;
  readonly bypassImmune?: boolean;
}

export interface PermissionGuard {
  evaluate(
    verdicts: readonly PermissionVerdict[],
    options?: { readonly bypass?: boolean }
  ): PermissionVerdict;
}

const RANK: Readonly<Record<PermissionBehavior, number>> = {
  PASSTHROUGH: 0,
  ALLOW: 1,
  ASK: 2,
  DENY: 3,
};

/** 取更严的一侧；同级保留带 reason 的一侧，保证拒绝原因不被静默丢弃。 */
export function stricterOf(left: PermissionVerdict, right: PermissionVerdict): PermissionVerdict {
  if (RANK[right.behavior] !== RANK[left.behavior]) {
    return RANK[right.behavior] > RANK[left.behavior] ? right : left;
  }
  return right.reason !== undefined ? right : left;
}

export function createPermissionGuard(): PermissionGuard {
  return {
    /**
     * 单调裁决（T-23 / AC-23）：RANK 保证 DENY 不可被 ALLOW 提升；
     * bypass 只能跳过非免疫 ASK（免确认），DENY 无论是否免疫一律参与竞争——
     * 任意 listener 顺序下结果相同（DENY 先到或后到都不翻回）。
     */
    evaluate(verdicts, options = {}) {
      let winner: PermissionVerdict = { behavior: "PASSTHROUGH" };
      for (const verdict of verdicts) {
        if (options.bypass === true && verdict.behavior === "ASK" && verdict.bypassImmune !== true) {
          continue;
        }
        if (RANK[verdict.behavior] > RANK[winner.behavior]) winner = verdict;
      }
      return winner;
    },
  };
}
