import { createToolResultMessage, normalizeToolArgs, toolInput, toolName, type PipelineToolCall, type ToolCall as UnifiedToolCall } from "./types";
import type { ToolDescriptor, ToolUpdate, ToolExecuteContext } from "./tool-registry";
import type { ToolLeaseOutcome } from "./tool-leases";
import type { ToolCall, ToolResult, BatchContext, AfterToolCallInput } from "./pipeline-types";
import { errorMessage, ToolTimeoutError, errorResult, rejectCall, runBeforeHooks, runAfterHooks, validateInput, type MutableAfter } from "./pipeline-hooks";

export interface PreparedToolCall {
  readonly kind: "prepared";
  readonly call: ToolCall;
  readonly tool: ToolDescriptor;
  readonly args: Readonly<Record<string, unknown>>;
  readonly terminate: boolean;
}

export function isPreparedToolCall(value: PreparedToolCall | ToolResult): value is PreparedToolCall {
  return (value as PreparedToolCall).kind === "prepared";
}

export interface ExecutedToolCall {
  readonly kind: "executed";
  readonly prepared: PreparedToolCall;
  readonly output: unknown;
  readonly durationMs: number;
  readonly isError: boolean;
  readonly reason?: string;
  readonly outcome?: ToolLeaseOutcome;
  readonly reconciliation?: boolean;
  readonly terminate: boolean;
  readonly structuredContent?: unknown;
  readonly updates: readonly { readonly partialResult: unknown }[];
}

function asPipelineCall(call: UnifiedToolCall): PipelineToolCall {
  return {
    ...call,
    tool: call.tool ?? call.name ?? "",
    input: normalizeToolArgs(toolInput(call)),
  };
}

/** prepare 阶段：查工具 → prepareArguments → 校验 → 权限 → beforeToolCall → 异常归一化。 */
export async function prepareToolCall(
  call: UnifiedToolCall,
  ctx: BatchContext
): Promise<PreparedToolCall | ToolResult> {
  const normalized = asPipelineCall(call);
  const clock = ctx.clock ?? (() => performance.now());
  const tool = ctx.registry.getTool(toolName(normalized));
  if (tool === undefined) {
    return rejectCall(normalized, "TOOL_NOT_FOUND", clock(), clock(), ctx, "prepare", normalizeToolArgs(toolInput(normalized)));
  }

  try {
    let raw: unknown = toolInput(normalized);
    if (tool.prepareArguments !== undefined) raw = await tool.prepareArguments(raw);
    const preparedArgs = normalizeToolArgs(raw);
    validateInput(tool, preparedArgs);


    const before = await runBeforeHooks({ call: normalized, tool: tool.name, args: preparedArgs }, ctx, ctx.signal);
    if (before.block === true) {
      const reason = `TOOL_BLOCKED_BY_HOOK: ${before.reason ?? "blocked"}`;
      return {
        ...rejectCall(normalized, reason, clock(), clock(), ctx, "prepare", preparedArgs),
        terminate: before.terminate === true,
      };
    }
    // hook 改写参数后必须重新校验，否则 before 阶段能注入未声明字段。
    const args = before.args ?? preparedArgs;
    validateInput(tool, args);
    return {
      kind: "prepared",
      call: normalized,
      tool,
      args,
      terminate: before.terminate === true,
    };
  } catch (error) {
    return rejectCall(
      normalized,
      `TOOL_PREPARE_ERROR: ${errorMessage(error)}`,
      clock(), clock(), ctx, "prepare", normalizeToolArgs(toolInput(normalized))
    );
  }
}

/** execute 阶段：计时只包 execute()；retry/timeout 归一化为错误结果；onUpdate 迟到丢弃。 */
export async function executePreparedToolCall(
  prepared: PreparedToolCall,
  ctx: BatchContext
): Promise<ExecutedToolCall> {
  const clock = ctx.clock ?? (() => performance.now());
  const call = prepared.call;
  const lease = ctx.toolLeases?.acquire(call.id, [ctx.controller?.signal, ctx.signal]);
  const parentSignal = ctx.controller?.signal ?? ctx.signal;
  const timeoutMs = prepared.tool.timeoutMs ?? ctx.timeoutMs;
  // 无超时且已有父信号时沿用父信号的身份（既有契约）；超时或无父信号时交给独立 lease。
  const execSignal = timeoutMs !== undefined || parentSignal === undefined ? lease?.signal ?? parentSignal : parentSignal;
  let settled = false;
  let terminateRequested = false;
  const pending: Promise<unknown>[] = [];
  const updates: Array<{ readonly partialResult: unknown }> = [];
  const exec: ToolExecuteContext = {
    onUpdate(partialResult) {
      if (settled) return;
      updates.push({ partialResult });
      const update: ToolUpdate = {
        callId: call.id,
        tool: toolName(call),
        phase: "update",
        partialResult,
        terminate: () => {
          terminateRequested = true;
        },
      };
      const returned = ctx.onUpdate?.(update);
      if (returned !== undefined && typeof (returned as PromiseLike<unknown>).then === "function") {
        pending.push(Promise.resolve(returned));
      }
    },
    terminate: () => {
      // 仅记录本调用意图；整批全 terminate 才由 shouldTerminateToolBatch 停止。
      terminateRequested = true;
    },
    terminated: () => ctx.controller?.terminated === true,
    signal: execSignal,
  };

  const startedAt = clock();
  let output: unknown;
  let endedAt = startedAt;
  let executionError: unknown;
  let timeoutUnconfirmed = false;
  const maxAttempts = Math.max(1, prepared.tool.retry?.maxAttempts ?? 1);
  const retryDelay = Math.max(0, prepared.tool.retry?.delayMs ?? 0);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let attemptSettled = false;
    let notifySettled: (() => void) | undefined;
    const settledPromise = new Promise<void>((resolve) => {
      notifySettled = resolve;
    });
    try {
      const returned = prepared.tool.execute(prepared.args, exec);
      if (
        returned !== null &&
        typeof returned === "object" &&
        typeof (returned as PromiseLike<unknown>).then === "function"
      ) {
        output = await new Promise<unknown>((resolve, reject) => {
          const timer =
            timeoutMs === undefined
              ? undefined
              : setTimeout(() => {
                  // 超时只取消本次调用的独立 lease，不触碰整批的 signal。
                  lease?.cancel("TOOL_TIMEOUT");
                  reject(new ToolTimeoutError());
                }, timeoutMs);
          Promise.resolve(returned).then(
            (value) => {
              if (timer !== undefined) clearTimeout(timer);
              endedAt = clock();
              attemptSettled = true;
              notifySettled?.();
              resolve(value);
            },
            (error) => {
              if (timer !== undefined) clearTimeout(timer);
              endedAt = clock();
              attemptSettled = true;
              notifySettled?.();
              reject(error);
            }
          );
        });
      } else {
        // 同步返回时立刻停表，后续 onUpdate 的 promise 等待不计入 durationMs。
        endedAt = clock();
        attemptSettled = true;
        notifySettled?.();
        output = returned;
      }
      lease?.settle("completed");
      executionError = undefined;
      break;
    } catch (error) {
      executionError = error;
      if (!attemptSettled) endedAt = clock();
      if (error instanceof ToolTimeoutError) {
        // 取消后给工具一个确认窗口；未确认即视为 unknown，绝不按普通可重试失败处理。
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        const confirmed = await Promise.race([
          settledPromise.then(() => true as const),
          new Promise<false>((resolve) => {
            graceTimer = setTimeout(() => resolve(false), Math.max(0, ctx.timeoutConfirmationMs ?? 25));
          }),
        ]);
        if (graceTimer !== undefined) clearTimeout(graceTimer);
        timeoutUnconfirmed = !confirmed;
        lease?.settle(confirmed ? "cancelled" : "unknown");
        break;
      }
      if (attempt < maxAttempts && retryDelay > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  }
  if (lease !== undefined && lease.outcome === undefined) {
    lease.settle(lease.signal.aborted ? "cancelled" : "completed");
  }
  settled = true;
  await Promise.allSettled(pending);
  const durationMs = Math.max(0, endedAt - startedAt);
  const terminate = prepared.terminate || terminateRequested;
  const failure = (
    reason: string,
    options: { readonly outcome?: "cancelled" | "unknown"; readonly reconciliation?: boolean } = {}
  ): ExecutedToolCall => ({
    kind: "executed",
    prepared,
    output: { error: reason },
    durationMs,
    isError: true,
    reason,
    outcome: options.outcome ?? "completed",
    ...(options.reconciliation === true ? { reconciliation: true } : {}),
    terminate,
    updates,
  });

  if (executionError instanceof ToolTimeoutError) {
    const reason = timeoutUnconfirmed ? "TOOL_TIMEOUT_UNKNOWN" : "TOOL_TIMEOUT";
    ctx.audit?.({
      call,
      tool: toolName(call),
      args: prepared.args,
      reason,
      phase: "execute",
    });
    return failure(reason, {
      ...(timeoutUnconfirmed ? { outcome: "unknown" as const, reconciliation: true } : { outcome: "cancelled" as const }),
    });
  }
  if (executionError !== undefined) {
    return failure(`TOOL_EXECUTION_ERROR: ${errorMessage(executionError)}`);
  }
  if (output === undefined || output === null) return failure("TOOL_OUTPUT_MISSING");

  const maxOutputChars = ctx.budgets?.maxOutputChars;
  if (maxOutputChars !== undefined) {
    let serialized: string;
    try {
      serialized = JSON.stringify(output);
    } catch {
      serialized = String(output);
    }
    if (serialized.length > maxOutputChars) return failure("TOOL_OUTPUT_BUDGET_EXCEEDED");
  }
  const outputSchema = prepared.tool.outputSchema;
  if (outputSchema !== undefined && typeof output === "object" && output !== null) {
    const extra = Object.keys(output as Record<string, unknown>).find((key) => !outputSchema.includes(key));
    if (extra !== undefined) return failure(`TOOL_OUTPUT_EXTRA_FIELD: ${extra}`);
  }

  const failedOutput =
    typeof output === "object" && output !== null && (output as { ok?: unknown }).ok === false;
  const structuredContent =
    typeof output === "object" && output !== null
      ? (output as Record<string, unknown>).structuredContent
      : undefined;
  return {
    kind: "executed",
    prepared,
    output,
    durationMs,
    isError: failedOutput,
    outcome: "completed",
    ...(failedOutput ? { reason: "TOOL_OUTPUT_ERROR" } : {}),
    terminate,
    structuredContent,
    updates,
  };
}

/** finalize 阶段：afterToolCall 按字段覆盖 → structuredContent 规则 → toolResult 消息。 */
export async function finalizeExecutedToolCall(
  executed: ExecutedToolCall,
  ctx: BatchContext
): Promise<ToolResult> {
  const input: AfterToolCallInput = {
    call: executed.prepared.call,
    output: executed.output,
    isError: executed.isError,
    durationMs: executed.durationMs,
    reason: executed.reason,
  };
  let after: MutableAfter = {};
  try {
    after = await runAfterHooks(input, ctx, ctx.signal);
  } catch (error) {
    const reason = `TOOL_FINALIZE_ERROR: ${errorMessage(error)}`;
    return createToolResultMessage(executed.prepared.call, {
      ...errorResult(executed.prepared.call, reason, 0, executed.durationMs),
      terminate: executed.terminate,
      updates: executed.updates,
    }) as ToolResult;
  }

  const output = after.content !== undefined ? after.content : executed.output;
  const structuredContent =
    after.structuredContent !== undefined
      ? after.structuredContent
      : after.content !== undefined
        ? undefined
        : executed.structuredContent;
  const result: ToolResult = {
    callId: executed.prepared.call.id,
    tool: toolName(executed.prepared.call),
    args: toolInput(executed.prepared.call),
    output,
    isError: after.isError ?? executed.isError,
    durationMs: executed.durationMs,
    reason: executed.reason,
    outcome: executed.outcome,
    ...(executed.reconciliation === true ? { reconciliation: true } : {}),
    terminate: after.terminate ?? executed.terminate,
    structuredContent,
    details: after.details,
    usage: after.usage,
    updates: executed.updates,
  };
  const cleanup = executed.prepared.tool.cleanup;
  if (cleanup !== undefined) {
    try {
      await cleanup({ callId: result.callId, tool: result.tool ?? "", output });
    } catch (error) {
      const reason = `TOOL_CLEANUP_FAILED: ${errorMessage(error)}`;
      return createToolResultMessage(executed.prepared.call, {
        ...errorResult(executed.prepared.call, reason, 0, executed.durationMs),
        terminate: executed.terminate,
        updates: executed.updates,
      }) as ToolResult;
    }
  }
  return createToolResultMessage(executed.prepared.call, result) as ToolResult;
}

/** 发布：先经过 publisher（facade 的 durable commit 回填），再按完成顺序通知 sink。 */
export async function publishResult(
  result: ToolResult,
  ctx: BatchContext,
  options: { readonly sink?: boolean } = {}
): Promise<ToolResult> {
  try {
    const published = ctx.publisher === undefined ? result : await ctx.publisher(result);
    if (options.sink !== false && ctx.completionSink !== undefined) await ctx.completionSink(published);
    return published;
  } catch (error) {
    const reason = `TOOL_PUBLISH_ERROR: ${errorMessage(error)}`;
    return { ...result, isError: true, reason, output: { error: reason } };
  }
}

/** 三段管线的串行编排，供 executeBatch 与嵌套调用复用。 */
export async function executeCall(call: UnifiedToolCall, ctx: BatchContext): Promise<ToolResult> {
  const prepared = await prepareToolCall(call, ctx);
  if (!isPreparedToolCall(prepared)) return prepared;
  return finalizeExecutedToolCall(await executePreparedToolCall(prepared, ctx), ctx);
}

export { asPipelineCall };
