import {
  asNextTurnUpdate,
  classifyRecap,
  createCompactionListener,
  declareToolChanges,
  runLoop,
  type AgentMessage,
  type AssistantMessageEvent,
  type AssistantResult,
  type LoopRuntime,
  type PluginTool,
  type SourcePollPhase,
  type ToolCall,
  type UsageSnapshot,
} from "@zeta-agent/agent-framework";
import { isLoopDecision, projectCompactionMessages, streamErrorMessage } from "./transcript";
import type { AgentContext } from "./context";
import {
  AGENT_ERROR_CODES,
  createRunResult,
  type AgentRunErrorCode,
  type AgentRunError,
  type AgentToolSchema,
  type RunResult,
} from "./types.stream";

/** 模型在纯文本流中用该标记请求工具调用（stub 期间尚无结构化 tool-call 通道）。 */
const TOOL_MARKER_RE = /@@TOOL:([A-Za-z0-9_.:-]+):(.*?)@@/g;
// 与 runLoop 的默认终局判断相反：无工具调用的单轮也应结束，而非显式续跑。
const TURN_CONTINUE_DECISION = { action: "continue" } as const;
const TURN_END_DECISION = { action: "end" } as const;

/** 从真实工具声明投影 provider schema：builtin、插件、loadout 与 MCP 共用同一来源。 */
export function toToolSchema(tool: PluginTool): AgentToolSchema {
  return {
    name: tool.name,
    description: tool.description ?? tool.name,
    parameters: (tool.parameters ?? []).map((parameter) => ({
      name: parameter.name,
      type: parameter.type,
      description: parameter.description ?? parameter.name,
      ...(parameter.required === true ? { required: true } : {}),
    })),
    ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
    ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
  };
}

function isAgentRunErrorCode(value: unknown): value is AgentRunErrorCode {
  return value === AGENT_ERROR_CODES.PROVIDER_FAILED
    || value === AGENT_ERROR_CODES.TOOL_FAILED
    || value === AGENT_ERROR_CODES.RUN_FAILED;
}

/** 错误分类只读结构化字段；message 文本永不参与判定。 */
function toRunError(error: unknown, fallback: AgentRunErrorCode): AgentRunError {
  if (typeof error === "object" && error !== null) {
    const record = error as { readonly code?: unknown; readonly retryable?: unknown; readonly status?: unknown };
    const code = isAgentRunErrorCode(record.code) ? record.code : fallback;
    const sourceCode = typeof record.code === "string" && !isAgentRunErrorCode(record.code) ? record.code : undefined;
    const status = typeof record.status === "number" ? record.status : undefined;
    const retryable = typeof record.retryable === "boolean"
      ? record.retryable
      : status === 429 || (status !== undefined && status >= 500);
    return {
      code,
      message: streamErrorMessage(error),
      ...(sourceCode === undefined ? {} : { sourceCode }),
      ...(retryable ? { retryable: true } : {}),
    };
  }
  return { code: fallback, message: streamErrorMessage(error) };
}

/** provider schema 从最终 active registry 生成，未支持工具不进入模型可见面。 */
export function providerToolSchemas(ctx: AgentContext): AgentToolSchema[] {
  const active = new Set(ctx.activeToolNamesSnapshot());
  const schemas = new Map<string, AgentToolSchema>();
  const add = (tool: PluginTool): void => {
    if (active.has(tool.name)) schemas.set(tool.name, toToolSchema(tool));
  };
  for (const tool of ctx.toolDefinitions) add(tool);
  for (const entry of ctx.pluginTools.values()) add(entry.tool);
  for (const tool of ctx.declaredLoadout.values()) add(tool);
  return [...schemas.values()];
}

/** 把已拼接的文本投影为 message_update 所需的流式部分快照。 */
function textSnapshot(content: string): AssistantMessageEvent {
  return { type: "text_delta", delta: content };
}

export function startRun(ctx: AgentContext, userText: string | undefined, externalSignal?: AbortSignal): Promise<RunResult> {
  if (ctx.disposed) throw new Error("AGENT_DISPOSED: dispose 后不再接受新 run");
  if (ctx.activeRun !== undefined) throw new Error("ACTIVE_RUN: 同一 Agent 同时只能运行一个 prompt/continue");
  const controller = new AbortController();
  const onAbort = (): void => {
    ctx.aborted = true;
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal?.aborted === true) onAbort();
  else externalSignal?.addEventListener("abort", onAbort, { once: true });
  const lease: RunLease = { generation: ++ctx.generation, controller, promise: Promise.resolve(createRunResult([])) };
  ctx.activeRun = lease;
  ctx.aborted = false;
  ctx.lastTurnHadNativeTools = false;
  const execution = ctx.withScope(() => executeRun(ctx, lease, userText)).finally(() => {
    externalSignal?.removeEventListener("abort", onAbort);
    if (ctx.activeRun === lease) ctx.activeRun = undefined;
  });
  lease.promise = execution;
  return execution;
}

interface RunLease {
  readonly generation: number;
  readonly controller: AbortController;
  promise: Promise<RunResult>;
}

export async function executeRun(ctx: AgentContext, lease: RunLease, userText?: string): Promise<RunResult> {
  let runFailure: AgentRunError | undefined;
  const signal = lease.controller.signal;
  const initialMessageCount = ctx.stream.getState().messages.length;
  ctx.activeSignal = signal;
  if (userText === undefined && ctx.stream.getState().messages.length === 0) return createRunResult(ctx.stream.getState().messages);
  await ctx.stream.emit({ type: "agent_start" }, signal);
  // task 贡献作为后台作业在轮首执行（失败不影响主流程，由 hook chain 归一化）。
  const tasks = ctx.dispatchScope.getStore()?.tasks
    ?? ctx.taskRegistry.snapshot().map((slot) => ({ name: slot.name, handler: slot.value }));
  for (const task of tasks) {
    try {
      await task.handler?.();
    } catch (error) {
      ctx.fiberLogger.warn(`plugin task ${task.name} failed: ${String(error)}`);
    }
  }

  if (userText !== undefined) ctx.inbox.steer({ role: "user", content: userText });
  await ctx.pollQueueSources(signal);
  // followUp 不在这里 promote：自然终局由 runLoop 外层 pollFollowUp 消费；
  // 硬终局保留的队列在下一个 run 的自然终局外层消费，不会永久滞留。

  // 工具域在 agent 作用域只建一次；每回合仅重置发射槽与 durable commit 快照。
  ctx.emissionSlots = new Map<string, string>();
  ctx.commitPromise = undefined;
  ctx.committed = undefined;

  const effectiveStreamFn = ctx.activeStreamFn();
  const emitConverted = async (input: unknown): Promise<void> => {
    await ctx.hookRunEach("converter", input, signal, async (value) => {
      if (value !== undefined) await ctx.stream.emit(value as import("@zeta-agent/agent-framework").AgentEvent, signal);
    });
  };

  const runtime: LoopRuntime = {
    inbox: ctx.inbox,
    signal,
    turnBudget: ctx.options.turnBudget,
    emit: (event) => ctx.stream.emit(event, signal),
    getState: () => ctx.stream.getState(),
    prepareNextTurn: async (): Promise<import("@zeta-agent/agent-framework").NextTurnUpdate | undefined> =>
      asNextTurnUpdate(await ctx.hookRun("prepareNextTurn", ctx.stream.getState(), signal)),
    pollSources: async (phase: SourcePollPhase): Promise<void> => {
      await ctx.pollQueueSources(signal, phase === "prepareNextTurn" ? "steering" : "all");
    },
    declareToolChanges: () => {
      const next = ctx.toolNamesSnapshot();
      const delta = declareToolChanges(ctx.declaredToolNames, next);
      ctx.declaredToolNames = next;
      // 权限策略热更新不改变工具集合时返回 undefined，避免无意义的 system 声明/reload。
      return delta.messages.length > 0 ? delta : undefined;
    },
    prepareRequest: async (request) => {
      const base = (request ?? {}) as { readonly messages?: readonly AgentMessage[] };
      const projectedMessages = ctx.compaction === undefined
        ? (base.messages ?? [])
        : projectCompactionMessages(
            base.messages ?? [],
            ctx.compaction.surface.entries(),
            ctx.compactionOptions?.maxOutputBytes
          );
      const prompt = ctx.resolveSystemPrompt();
      // 系统提示词只进入请求，不写入会话状态，避免 transcript 出现 system 行。
      // 工具声明 system 消息可能排在 transcript 首位；按内容判重，保证提示词恰好注入一次。
      const alreadyInjected = projectedMessages.some((message) => message.role === "system" && message.content === prompt) === true;
      const seeded = {
        ...(request as object),
        messages:
          prompt.length > 0 && !alreadyInjected
            ? [{ role: "system" as const, content: prompt }, ...projectedMessages]
            : projectedMessages,
      };
      const transformed = await ctx.hookRun("contextTransform", seeded, signal);
      return await ctx.hookRun("prepareRequest", transformed, signal);
    },
    pollFollowUp: async () => {
      const followUps = ctx.inbox.poll("followUp").map((item) => item.body);
      return await ctx.hookRun("pollFollowUp", followUps, signal);
    },
    finishTurn: async (turn) => {
      const event = { type: "turn_end" as const, message: turn.message, toolResults: turn.toolResults };
      const outcome = await ctx.hookRun("turnBoundary", event, signal);
      if (isLoopDecision(outcome)) return outcome;
      // 原生工具调用需要显式续跑一轮，让模型消费工具结果。
      if (ctx.lastTurnHadNativeTools && turn.toolResults.length > 0) return TURN_CONTINUE_DECISION;
      // 文本标记协议保持单轮收束：结果已落盘，不能把 toolCalls 交给默认续跑反复解析。
      if (turn.toolResults.length > 0) return TURN_END_DECISION;
      // 无显式决策时交还 runLoop 走 natural end，由外层消费 follow-up / explicitContinuation。
      return undefined;
    },

    async streamAssistant(
      request: unknown,
      onPartial?: (message: AgentMessage) => void | Promise<void>,
    ): Promise<AssistantResult> {
      const updates: AssistantMessageEvent[] = [];
      let content = "";
      let thinking = "";
      const streamedCalls: Array<{ id?: string; name: string; arguments?: string }> = [];
      ctx.lastTurnHadNativeTools = false;
      let partialSeq = 0;
      let stopReason: AssistantResult["stopReason"] = "stop";
      let terminal: { usage?: UsageSnapshot; durationMs?: number; responseId?: string } = {};
      let failure: unknown;
      const snapshot = (): AgentMessage => ({
        role: "assistant",
        content,
        ...(thinking.length > 0 ? { thinking } : {}),
      });
      try {
        if (effectiveStreamFn !== undefined) {
          const base = (request ?? {}) as Partial<import("./types.stream").AgentStreamRequest>;
          const enriched: import("./types.stream").AgentStreamRequest = {
            ...base,
            messages: base.messages ?? [],
            tools: base.tools ?? providerToolSchemas(ctx),
            ...(ctx.reasoningEffort !== undefined ? { reasoningEffort: ctx.reasoningEffort } : {}),
            ...(ctx.providerId !== undefined ? { provider: ctx.providerId } : {}),
            ...(ctx.modelRef !== undefined ? { model: ctx.modelRef } : {}),
            signal,
          } as import("./types.stream").AgentStreamRequest;
          for await (const chunk of effectiveStreamFn(enriched)) {
            if (signal.aborted) { stopReason = "aborted"; break; }
            if (typeof chunk === "string") {
              await emitConverted(chunk);
              content += chunk;
            } else if (chunk.type === "text") {
              content += chunk.text;
            } else if (chunk.type === "reasoning") {
              await emitConverted(chunk.text);
              thinking += chunk.text;
            } else if (chunk.type === "tool_call") {
              streamedCalls.push(chunk);
            } else if (chunk.type === "done") {
              stopReason = chunk.stopReason;
              terminal = {
                ...(typeof chunk.usage === "object" && chunk.usage !== null ? { usage: chunk.usage as UsageSnapshot } : {}),
                ...(chunk.durationMs !== undefined ? { durationMs: chunk.durationMs } : {}),
                ...(chunk.responseId !== undefined ? { responseId: chunk.responseId } : {}),
              };
              break;
            } else if (chunk.type === "error") {
              stopReason = "error";
              failure = chunk.error;
              runFailure = toRunError(chunk.error, AGENT_ERROR_CODES.PROVIDER_FAILED);
              terminal = {
                ...(chunk.durationMs !== undefined ? { durationMs: chunk.durationMs } : {}),
                ...(chunk.responseId !== undefined ? { responseId: chunk.responseId } : {}),
              };
              break;
            }
            if (onPartial !== undefined && (content.length > 0 || thinking.length > 0)) {
              partialSeq += 1;
              await onPartial(snapshot());
              updates.push({ type: "text_delta", delta: content, seq: partialSeq });
            }
          }
        }
      } catch (error) {
        stopReason = signal.aborted ? "aborted" : "error";
        failure = error;
        runFailure = toRunError(error, AGENT_ERROR_CODES.PROVIDER_FAILED);
      }
      if (signal.aborted) stopReason = "aborted";

      const toolCalls: ToolCall[] = [];
      const records: import("@zeta-agent/agent-framework").AgentToolCallRecord[] = [];
      ctx.lastTurnHadNativeTools = streamedCalls.length > 0;
      if (stopReason !== "error" && stopReason !== "aborted") {
        for (const call of streamedCalls) {
          const id = call.id ?? `call-${toolCalls.length + 1}`;
          let args: unknown = {};
          try {
            args = JSON.parse(call.arguments ?? "{}") as unknown;
          } catch {
            // 参数流式拼装失败时按空对象处理，由工具实现拒绝。
          }
          toolCalls.push({ id, name: call.name, args });
          records.push({ id, name: call.name, arguments: call.arguments ?? JSON.stringify(args) });
        }
        // 文本标记是可选的兼容通道：默认关闭，正文中的标记保持为普通文本，
        // 不进入工具执行路径；只有显式 opt-in 时才解析并消费标记。
        if (ctx.allowTextToolMarkers) {
          for (const match of content.matchAll(TOOL_MARKER_RE)) {
            const name = match[1];
            if (name === undefined) continue;
            let args: unknown = {};
            try {
              args = JSON.parse(match[2] ?? "{}") as unknown;
            } catch {
              // 参数非法时按空对象处理，由工具实现决定如何拒绝。
            }
            const id = `call-${toolCalls.length + 1}`;
            toolCalls.push({ id, name, args });
            records.push({ id, name, arguments: match[2] ?? "{}" });
          }
        }
      }

      return {
        message: {
          role: "assistant",
          content: stopReason === "error"
            ? streamErrorMessage(failure)
            : ctx.allowTextToolMarkers ? content.replace(TOOL_MARKER_RE, "") : content,
          ...(thinking.length > 0 ? { thinking } : {}),
          ...(stopReason === "error" && runFailure !== undefined
            ? { errorCode: runFailure.code, ...(runFailure.retryable === true ? { retryable: true } : {}) }
            : {}),
          ...(records.length > 0 ? { toolCalls: records } : {}),
          ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
          ...(terminal.durationMs !== undefined ? { durationMs: terminal.durationMs } : {}),
          ...(terminal.responseId !== undefined ? { responseId: terminal.responseId } : {}),
        },
        toolCalls,
        stopReason,
        ...terminal,
        ...(failure !== undefined ? { error: failure } : {}),
        // 增量已在流式过程中通过 onPartial 发出，避免重复。
        updates: onPartial === undefined ? updates : [],
      };
    },

    toolPipeline: ctx.activePipeline,
  };

  const unsubscribeCompaction = ctx.compaction === undefined || ctx.compactionOptions === undefined
    ? undefined
    : ctx.stream.subscribe(createCompactionListener({
        budget: ctx.compactionBudget!,
        surface: ctx.compaction.surface,
        offloader: ctx.compaction.offloader,
        persist: ctx.persistCompaction,
        // system 提示词只存在请求里；构造 recap 时作为合成 system 条目逐字进入 objective。
        buildRecap: (block, uris) => {
          const prompt = ctx.resolveSystemPrompt();
          return classifyRecap(
            prompt.length > 0
              ? [{ kind: "message", message: { role: "system", content: prompt } } as const, ...block]
              : block,
            uris
          );
        },
        emit: ctx.emitCompaction,
        budgetTracker: ctx.compaction.budgetTracker,
        signal,
      }));
  let caughtError: AgentRunError | undefined;
  try {
    await runLoop(runtime);
  } catch (error) {
    caughtError = toRunError(error, AGENT_ERROR_CODES.RUN_FAILED);
  }
  const error = runFailure ?? caughtError;
  if (error !== undefined) {
    ctx.lastRunError = error;
    await ctx.stream.emit({ type: "run_error", error }, signal);
  }
  unsubscribeCompaction?.();
  const allMessages = ctx.stream.getState().messages;
  ctx.lastRunMessages = allMessages.slice(initialMessageCount);
  return createRunResult(allMessages, error);
}
