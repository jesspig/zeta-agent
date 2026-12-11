import {
  executePreparedToolCall,
  finalizeExecutedToolCall,
  isPreparedToolCall,
  prepareToolCall,
  publishResult,
  resolveToolExecutionMode,
  shouldTerminateToolBatch,
  type BatchContext,
  type PreparedToolCall,
  type ToolResult,
} from "./pipeline";
import type { PipelineToolCall } from "./types";

export interface ConditionalCall extends PipelineToolCall {
  readonly dependsOn?: readonly string[];
}

export type ParallelContext = BatchContext;

function blockedResult(call: ConditionalCall, reason: string): ToolResult {
  const output = { error: reason };
  return {
    callId: call.id,
    tool: call.tool,
    args: call.input,
    output,
    isError: true,
    durationMs: 0,
    reason,
    message: {
      role: "toolResult",
      content: output,
      toolCallId: call.id,
      toolName: call.tool,
    },
  };
}

type PreparedLevelItem =
  | { readonly kind: "blocked"; readonly result: ToolResult }
  | { readonly kind: "prepared"; readonly outcome: PreparedToolCall | ToolResult };

export async function executeConditionalBatch(
  batch: readonly ConditionalCall[],
  ctx: ParallelContext
): Promise<readonly ToolResult[]> {
  const results = new Map<string, ToolResult>();
  const remaining = new Map(batch.map((call) => [call.id, call]));
  const blockedFromPriorBatch = ctx.controller?.terminated === true;
  const sequential = resolveToolExecutionMode(batch, ctx) === "sequential";

  while (remaining.size > 0) {
    const level: ConditionalCall[] = [];
    for (const call of remaining.values()) {
      if ((call.dependsOn ?? []).every((dep) => !remaining.has(dep))) level.push(call);
    }
    if (level.length === 0) level.push(...remaining.values());
    for (const call of level) remaining.delete(call.id);

    const preflighted: PreparedLevelItem[] = [];
    for (const call of level) {
      if (blockedFromPriorBatch) {
        preflighted.push({ kind: "blocked", result: blockedResult(call, "BATCH_TERMINATED") });
        continue;
      }
      const unmet = (call.dependsOn ?? []).some(
        (dep) => !results.has(dep) || results.get(dep)?.isError === true
      );
      if (unmet) {
        preflighted.push({ kind: "blocked", result: blockedResult(call, "TOOL_DEPENDENCY_UNSATISFIED") });
        continue;
      }
      preflighted.push({ kind: "prepared", outcome: await prepareToolCall(call, ctx) });
    }

    const runItem = async (item: PreparedLevelItem): Promise<ToolResult> => {
      if (item.kind === "blocked") return publishResult(item.result, ctx);
      if (!isPreparedToolCall(item.outcome)) return publishResult(item.outcome, ctx);
      const finalized = await finalizeExecutedToolCall(await executePreparedToolCall(item.outcome, ctx), ctx);
      return publishResult(finalized, ctx);
    };
    const settled: readonly PromiseSettledResult<ToolResult>[] = sequential
      ? await (async () => {
          const outcomes: PromiseSettledResult<ToolResult>[] = [];
          for (const item of preflighted) {
            try {
              outcomes.push({ status: "fulfilled", value: await runItem(item) });
            } catch (error) {
              outcomes.push({ status: "rejected", reason: error });
            }
          }
          return outcomes;
        })()
      : await Promise.allSettled(preflighted.map(runItem));
    settled.forEach((outcome, index) => {
      const call = level[index]!;
      results.set(
        call.id,
        outcome.status === "fulfilled"
          ? outcome.value
          : blockedResult(call, `TOOL_BATCH_REJECTED: ${String(outcome.reason)}`),
      );
    });
  }

  const finalized = batch.map((call) => results.get(call.id) as ToolResult);
  if (ctx.controller !== undefined && shouldTerminateToolBatch(finalized)) {
    ctx.controller.terminate("all-terminated");
    return finalized.map((result) => ({ ...result, terminate: true }));
  }
  return finalized;
}
