import type { AgentMessage } from "../runtime/agent";
import { shouldTerminateToolBatch, toolName, type ToolCall as UnifiedToolCall, type ToolCompletionSink, type ToolDeclarationDelta, type ToolExecutionMode, type ToolResult as UnifiedToolResult } from "./types";
import type { ToolResult, BatchContext } from "./pipeline-types";
import { errorResult } from "./pipeline-hooks";
import { asPipelineCall, isPreparedToolCall, prepareToolCall, executePreparedToolCall, finalizeExecutedToolCall, publishResult, executeCall, type PreparedToolCall, type ExecutedToolCall } from "./pipeline-execute";

export function resolveToolExecutionMode(batch: readonly UnifiedToolCall[], ctx: BatchContext): ToolExecutionMode {
  const configured = ctx.toolExecution;
  const global = typeof configured === "string" ? configured : configured?.mode;
  if (global === "sequential" || global === "parallel") return global;
  for (const call of batch) {
    if (call.executionMode === "sequential") return "sequential";
    if (ctx.registry.getTool(toolName(call))?.executionMode === "sequential") return "sequential";
  }
  return "parallel";
}

function budgetBlocked(call: UnifiedToolCall): ToolResult {
  return errorResult(asPipelineCall(call), "TOOL_CALL_BUDGET_EXCEEDED", 0, 0);
}

/** 兼容导出：默认并行；preflight 串行，执行并行，完成即发布，结果按源码顺序落盘。 */
export async function executeBatch(
  batch: readonly UnifiedToolCall[],
  ctx: BatchContext
): Promise<readonly ToolResult[]> {
  if (resolveToolExecutionMode(batch, ctx) === "sequential") {
    const results: ToolResult[] = [];
    for (const [index, call] of batch.entries()) {
      const overBudget = ctx.budgets?.maxToolCalls !== undefined && index >= ctx.budgets.maxToolCalls;
      const result = overBudget ? budgetBlocked(call) : await executeCall(call, ctx);
      results.push(await publishResult(result, ctx));
    }
    return results;
  }

  const prepared: Array<PreparedToolCall | ToolResult> = [];
  for (const [index, call] of batch.entries()) {
    if (ctx.budgets?.maxToolCalls !== undefined && index >= ctx.budgets.maxToolCalls) {
      prepared.push(budgetBlocked(call));
    } else {
      prepared.push(await prepareToolCall(call, ctx));
    }
  }
  return Promise.all(
    prepared.map(async (item) => {
      const result = isPreparedToolCall(item)
        ? await finalizeExecutedToolCall(await executePreparedToolCall(item, ctx), ctx)
        : item;
      return publishResult(result, ctx);
    })
  );
}

/**
 * 公开嵌套调用入口：与模型工具共用 registry/hooks/审计/effects/timeout/cleanup；
 * 只关掉事件 sink 与消息追加，publisher（durable commit）仍走同一路径。
 */
export async function runToolCall(call: UnifiedToolCall, ctx: BatchContext): Promise<ToolResult> {
  const result = await publishResult(await executeCall(call, ctx), ctx, { sink: false });
  const { message: _message, ...withoutMessage } = result;
  void _message;
  return withoutMessage;
}

function declarationName(value: string | { readonly name: string }): string {
  return typeof value === "string" ? value : value.name;
}

/** 工具声明 delta：以 system 消息承载工具清单变更，保持 system 消息为单一事实源。 */
export function declareToolChanges(
  previous: readonly (string | { readonly name: string })[],
  next: readonly (string | { readonly name: string })[],
  systemPrompt = ""
): ToolDeclarationDelta {
  const before = new Set(previous.map(declarationName));
  const after = new Set(next.map(declarationName));
  const toolsAdded = [...after].filter((name) => !before.has(name));
  const toolsRemoved = [...before].filter((name) => !after.has(name));
  const names = [...after].sort();
  const lines = [systemPrompt, `tools: ${names.join(", ")}`].filter((line) => line.length > 0);
  const message: AgentMessage = { role: "system", content: lines.join("\n") };
  const messages = toolsAdded.length > 0 || toolsRemoved.length > 0 || systemPrompt.length > 0 ? [message] : [];
  return { toolsAdded, toolsRemoved, messages };
}

export interface ToolPipeline {
  readonly context: BatchContext;
  prepareToolCall(call: UnifiedToolCall): Promise<PreparedToolCall | ToolResult>;
  executePreparedToolCall(prepared: PreparedToolCall): Promise<ExecutedToolCall>;
  finalizeExecutedToolCall(executed: ExecutedToolCall): Promise<ToolResult>;
  executeCall(call: UnifiedToolCall): Promise<ToolResult>;
  executeBatch(
    batch: readonly UnifiedToolCall[],
    signal?: AbortSignal,
    completionSink?: ToolCompletionSink
  ): Promise<readonly ToolResult[]>;
  runToolCall(call: UnifiedToolCall): Promise<ToolResult>;
  declareToolChanges(previous: readonly string[], next: readonly string[], systemPrompt?: string): ToolDeclarationDelta;
  shouldTerminate(results: readonly UnifiedToolResult[]): boolean;
}

/** 绑定上下文的管线句柄，供 loop 与嵌套调用共享同一实现。 */
export function createToolPipeline(ctx: BatchContext): ToolPipeline {
  return {
    context: ctx,
    prepareToolCall: (call) => prepareToolCall(call, ctx),
    executePreparedToolCall: (prepared) => executePreparedToolCall(prepared, ctx),
    finalizeExecutedToolCall: (executed) => finalizeExecutedToolCall(executed, ctx),
    executeCall: (call) => executeCall(call, ctx),
    executeBatch: (batch, signal, completionSink) =>
      executeBatch(batch, {
        ...ctx,
        ...(signal === undefined ? {} : { signal }),
        ...(completionSink === undefined ? {} : { completionSink }),
      }),
    runToolCall: (call) => runToolCall(call, ctx),
    declareToolChanges,
    shouldTerminate: shouldTerminateToolBatch,
  };
}
