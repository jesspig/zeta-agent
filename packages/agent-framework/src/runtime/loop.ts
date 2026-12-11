import { AGENT_RUN_FAILED } from "../agent-error";
import type {
  AgentEvent,
  AgentMessage,
  AgentState,
  AssistantMessageEvent,
} from "./agent";
import type {
  AgentDecision,
  DecisionWaterfall,
} from "./decision";
import { nextAction } from "./decision";
import type { Inbox, InboxMessage } from "./inbox";
import type { ToolPipeline } from "../tools/pipeline";
import { shouldTerminateToolBatch } from "../tools/pipeline";
import type {
  LoopToolCall,
  LoopToolResult,
  ToolCompletionSink,
  ToolDeclarationDelta,
  ToolResult as UnifiedToolResult,
} from "../tools/types";

export type { ToolExecutionUpdate } from "../tools/types";

export type LoopDecision =
  | { readonly action: "continue" }
  | { readonly action: "end" };

export type ToolCall = LoopToolCall;

export interface AssistantResult {
  readonly message: AgentMessage;
  readonly toolCalls: readonly ToolCall[];
  readonly stopReason: "stop" | "length" | "error" | "aborted";
  readonly updates?: readonly AssistantMessageEvent[];
  readonly usage?: unknown;
  readonly durationMs?: number;
  readonly responseId?: string;
  readonly error?: unknown;
}

export type ToolResult = LoopToolResult;

export interface LastTurn {
  readonly message: AgentMessage;
  readonly toolResults: readonly AgentMessage[];
  readonly newMessages?: readonly AgentMessage[];
}

export interface NextTurnUpdate {
  readonly context?: unknown;
  readonly messages?: readonly AgentMessage[];
  readonly model?: string;
  readonly thinkingLevel?: string;
}

export function asNextTurnUpdate(value: unknown): NextTurnUpdate | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if ("isStreaming" in record || "pendingToolCalls" in record || "systemPrompt" in record) return undefined;
  const update: NextTurnUpdate = {
    ...(record.context !== undefined ? { context: record.context } : {}),
    ...(Array.isArray(record.messages) ? { messages: record.messages as readonly AgentMessage[] } : {}),
    ...(typeof record.model === "string" ? { model: record.model } : {}),
    ...(typeof record.thinkingLevel === "string" ? { thinkingLevel: record.thinkingLevel } : {}),
  };
  return Object.keys(update).length > 0 ? update : undefined;
}

export type SourcePollPhase = "prepareNextTurn" | "finishTurn";

export interface LoopRuntime {
  readonly inbox: Inbox;
  readonly signal?: AbortSignal;
  emit(event: AgentEvent, signal?: AbortSignal): Promise<void> | void;
  getState(): AgentState;
  prepareNextTurn?(lastTurn: LastTurn | undefined, signal?: AbortSignal): NextTurnUpdate | unknown | void | Promise<NextTurnUpdate | unknown | void>;
  pollSources?(phase: SourcePollPhase, signal?: AbortSignal): void | Promise<void>;
  declareToolChanges?(signal?: AbortSignal): readonly AgentMessage[] | ToolDeclarationDelta | void | Promise<readonly AgentMessage[] | ToolDeclarationDelta | void>;
  prepareRequest?(request: unknown, signal?: AbortSignal): unknown | Promise<unknown>;
  streamAssistant(request: unknown, onPartial?: (message: AgentMessage, signal?: AbortSignal) => void | Promise<void>, signal?: AbortSignal): Promise<AssistantResult>;
  executeToolCalls?(calls: readonly ToolCall[], signal?: AbortSignal): Promise<readonly ToolResult[]>;
  toolPipeline?: ToolPipeline;
  finishTurn?(turn: LastTurn, signal?: AbortSignal): LoopDecision | undefined | void | Promise<LoopDecision | undefined | void>;
  decide?(state: AgentState, turn: LastTurn): LoopDecision;
  decision?(state: AgentState, turn: LastTurn): AgentDecision;
  waterfall?: DecisionWaterfall;
  pollFollowUp?(signal?: AbortSignal): readonly AgentMessage[] | Promise<readonly AgentMessage[]>;
  readonly allowTextToolMarkers?: boolean;
  readonly turnBudget?: number;
  onStep?(step: string): void;
}

export const RUN_LOOP_STEPS = [
  "prepareNextTurn",
  "declareToolChanges",
  "prepareRequest",
  "streamAssistant",
  "hardExitCheck",
  "executeToolCalls",
  "appendToolResultsAndFinishTurn",
  "decisionEnd",
  "decisionContinue",
  "outerFollowUpOrBreak",
  "emitAgentEnd",
] as const;

type TurnAction = "continue" | "end" | "natural";

async function resolveAction(
  runtime: LoopRuntime,
  turn: LastTurn,
  toolCallCount: number,
  signal?: AbortSignal
): Promise<TurnAction> {
  const legacy = await runtime.finishTurn?.(turn, signal);
  if (legacy !== undefined) return legacy.action;
  const legacyDecision = runtime.decide?.(runtime.getState(), turn);
  if (legacyDecision !== undefined) return legacyDecision.action;
  if (runtime.decision !== undefined || runtime.waterfall !== undefined) {
    const state = runtime.getState();
    const initial = runtime.decision?.(state, turn) ?? nextAction(state);
    const event: AgentEvent = { type: "turn_end", message: turn.message, toolResults: turn.toolResults };
    let decided: AgentDecision = initial;
    if (runtime.waterfall !== undefined) {
      try {
        decided = await runtime.waterfall.run(initial, { state, event });
      } catch {
        decided = nextAction(state);
      }
    }
    return decided.kind === "exit" ? "end" : "continue";
  }
  return toolCallCount > 0 ? "continue" : "natural";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return AGENT_RUN_FAILED;
}

export async function runLoop(runtime: LoopRuntime): Promise<AgentState> {
  const { inbox, signal } = runtime;
  const initialMessageCount = runtime.getState().messages.length;
  let lastTurn: LastTurn | undefined;
  let explicitContinuation = false;
  let ended = false;
  let enterInner = true;
  let hasMoreToolCalls = false;
  let turnCount = 0;
  let pending: readonly InboxMessage[] = inbox.poll("nextTurn");
  let nextTurnRequest: { context?: unknown; model?: string; thinkingLevel?: string } = {};
  let injectedMessageId = -1;

  const emit = async (event: AgentEvent): Promise<void> => {
    await runtime.emit(event, signal);
  };

  async function emitAgentEnd(): Promise<void> {
    if (ended) return;
    ended = true;
    runtime.onStep?.("emitAgentEnd");
    await emit({ type: "agent_end", messages: runtime.getState().messages.slice(initialMessageCount) });
  }

  async function announceMessage(message: AgentMessage): Promise<void> {
    await emit({ type: "message_start", message });
    await emit({ type: "message_end", message });
  }

  async function emitToolStarts(calls: readonly ToolCall[]): Promise<void> {
    for (const call of calls) {
      await emit({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.args });
    }
  }

  function toolUpdateEvent(toolCallId: string, toolName: string, args: unknown, partialResult: unknown): AgentEvent {
    return { type: "tool_execution_update", toolCallId, toolName, args, partialResult };
  }

  function toolEndEvent(
    result: { readonly callId: string; readonly isError?: boolean; readonly durationMs?: number },
    toolName: string,
    content: unknown,
    args?: unknown
  ): AgentEvent {
    return {
      type: "tool_execution_end",
      toolCallId: result.callId,
      toolName,
      ...(args !== undefined ? { args } : {}),
      result: content,
      isError: result.isError ?? false,
      ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
    };
  }

  await emit({ type: "turn_start" });

  while (true) {
    while (enterInner || pending.length > 0 || hasMoreToolCalls) {
      enterInner = false;
      if (lastTurn !== undefined) {
        runtime.onStep?.("prepareNextTurn");
        const update = asNextTurnUpdate(await runtime.prepareNextTurn?.(lastTurn, signal));
        if (update !== undefined) {
          const { messages, ...requestFields } = update;
          if (Object.keys(requestFields).length > 0) nextTurnRequest = { ...nextTurnRequest, ...requestFields };
          if (messages !== undefined) {
            pending = [...pending, ...messages.map((body) => ({ id: injectedMessageId--, body }))];
          }
        }
        await runtime.pollSources?.("prepareNextTurn", signal);
        pending = [...pending, ...inbox.poll("nextTurn"), ...inbox.poll("nextStep")];
        await emit({ type: "turn_start" });
      }

      runtime.onStep?.("declareToolChanges");
      const declared = await runtime.declareToolChanges?.(signal);
      if (declared !== undefined) {
        const deltaMessages = "messages" in declared ? declared.messages : declared;
        for (const message of deltaMessages) await announceMessage(message);
      }

      for (const item of pending) await announceMessage(item.body);
      pending = [];

      turnCount += 1;
      if (runtime.turnBudget !== undefined && turnCount > runtime.turnBudget) {
        await emitAgentEnd();
        return runtime.getState();
      }

      runtime.onStep?.("prepareRequest");
      const baseRequest = { ...nextTurnRequest, messages: runtime.getState().messages };
      const request = await runtime.prepareRequest?.(baseRequest, signal) ?? baseRequest;

      runtime.onStep?.("streamAssistant");
      await emit({ type: "message_start", message: { role: "assistant", content: "" } });
      let response: AssistantResult;
      try {
        response = await runtime.streamAssistant(request, async (partial) => {
          await emit({
            type: "message_update",
            message: partial,
            assistantMessageEvent: { type: "text_delta", delta: partial.content },
          });
        }, signal);
      } catch (error) {
        await emit({ type: "run_error", error: { code: errorCode(error), message: errorMessage(error) } });
        response = {
          message: { role: "assistant", content: "" },
          toolCalls: [],
          stopReason: "error",
          error,
        };
      }
      for (const update of response.updates ?? []) {
        await emit({ type: "message_update", message: response.message, assistantMessageEvent: update });
      }
      await emit({ type: "message_end", message: response.message });

      runtime.onStep?.("hardExitCheck");
      if (response.stopReason === "error" || response.stopReason === "aborted") {
        const turn: LastTurn = { message: response.message, toolResults: [] };
        await resolveAction(runtime, turn, 0, signal);
        await emit({ type: "turn_end", message: response.message, toolResults: [] });
        await emitAgentEnd();
        return runtime.getState();
      }

      runtime.onStep?.("executeToolCalls");
      const toolCalls = response.toolCalls;
      let results: readonly ToolResult[] = [];
      if (toolCalls.length > 0) {
        if (response.stopReason === "length") {
          results = toolCalls.map((call) => ({
            callId: call.id,
            message: { role: "toolResult", content: "truncated", toolCallId: call.id, toolName: call.name },
            isError: true,
          }));
        } else if (runtime.toolPipeline !== undefined) {
          const callsById = new Map(toolCalls.map((call) => [call.id, call]));
          await emitToolStarts(toolCalls);
          const sink: ToolCompletionSink = async (result) => {
            const call = callsById.get(result.callId);
            const name = result.tool ?? call?.name ?? "";
            const args = result.args ?? call?.args ?? {};
            for (const update of result.updates ?? []) {
              await emit(toolUpdateEvent(result.callId, name, args, update.partialResult));
            }
            await emit(toolEndEvent(result, name, result.message?.content ?? result.output, args));
          };
          const pipelineResults = await runtime.toolPipeline.executeBatch(toolCalls, signal, sink);
          results = pipelineResults.map((result) => result as ToolResult);
        } else if (runtime.executeToolCalls !== undefined) {
          results = await runtime.executeToolCalls(toolCalls, signal);
        }
        if (response.stopReason === "length" || runtime.toolPipeline === undefined) {
          await emitToolStarts(toolCalls);
          for (const result of results) {
            for (const update of result.updates ?? []) {
              await emit(toolUpdateEvent(result.callId, result.tool ?? "", {}, update.partialResult));
            }
            await emit(toolEndEvent(result, result.tool ?? "", result.message.content));
          }
        }
      }
      const terminating =
        results.length > 0 && shouldTerminateToolBatch(results as readonly UnifiedToolResult[]);

      runtime.onStep?.("appendToolResultsAndFinishTurn");
      const resultByCallId = new Map(results.map((result) => [result.callId, result]));
      const orderedResults = toolCalls
        .map((call) => resultByCallId.get(call.id))
        .filter((result): result is ToolResult => result !== undefined);
      const toolResultMessages = (orderedResults.length === results.length ? orderedResults : results).map(
        (result) => result.message
      );
      for (const message of toolResultMessages) {
        await emit({ type: "message_start", message });
        await emit({ type: "message_end", message });
      }
      const turn: LastTurn = { message: response.message, toolResults: toolResultMessages };
      const action: TurnAction = terminating ? "end" : await resolveAction(runtime, turn, toolCalls.length, signal);
      await emit({ type: "turn_end", message: response.message, toolResults: toolResultMessages });
      lastTurn = turn;
      if (!terminating && action === "continue") await runtime.pollSources?.("finishTurn", signal);

      runtime.onStep?.("decisionEnd");
      const shouldEnd = terminating || action === "end";
      runtime.onStep?.("decisionContinue");
      const shouldContinue = action === "continue";
      runtime.onStep?.("outerFollowUpOrBreak");
      if (shouldEnd) {
        await emitAgentEnd();
        return runtime.getState();
      }

      hasMoreToolCalls = shouldContinue && toolCalls.length > 0;
      if (inbox.size("nextTurn") > 0 || inbox.size("nextStep") > 0) enterInner = true;
      explicitContinuation = shouldContinue && toolCalls.length === 0
        && inbox.size("nextTurn") === 0 && inbox.size("nextStep") === 0;
    }

    runtime.onStep?.("outerFollowUpOrBreak");
    const followUps = runtime.pollFollowUp !== undefined
      ? await runtime.pollFollowUp(signal)
      : inbox.poll("followUp").map((item) => item.body);
    if (followUps.length > 0) {
      pending = followUps.map((body) => ({ id: 0, body }));
      explicitContinuation = false;
      continue;
    }
    if (explicitContinuation) {
      pending = [];
      enterInner = true;
      explicitContinuation = false;
      continue;
    }
    break;
  }

  await emitAgentEnd();
  return runtime.getState();
}
