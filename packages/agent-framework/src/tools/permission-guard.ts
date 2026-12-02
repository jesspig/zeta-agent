import type { Disposer } from "@zeta-agent/framework";
import type { AgentMessage } from "../runtime/agent";
import {
  createToolResultMessage,
  normalizeToolArgs,
  shouldTerminateToolBatch,
  toolInput,
  toolName,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type PipelineToolCall,
  type PipelineToolResult,
  type ToolBudgets,
  type ToolCall as UnifiedToolCall,
  type ToolCleanupContext,
  type ToolCompletionSink,
  type ToolInputSchema,
  type ToolResult as UnifiedToolResult,
  type ToolDeclarationDelta,
  type ToolExecutionConfig,
  type ToolExecutionMode,
  type ToolRetryPolicy,
} from "./types";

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
