import {
  aggregateUsage,
  projectSurfaceEntries,
  type AgentEvent,
  type AgentMessage,
  type LastTurn,
  type LoopDecision,

  type SurfaceEntry,
  type UsageSnapshot,
} from "@zeta-agent/agent-framework";
import type { SessionStore } from "../session/store";

export interface RestoredTranscript {
  readonly messages: readonly AgentMessage[];
  readonly systemPrompt: string;
  readonly declaredTools: readonly string[] | undefined;
}

export function isLoopDecision(value: unknown): value is LoopDecision {
  if (typeof value !== "object" || value === null) return false;
  const action = (value as { readonly action?: unknown }).action;
  return action === "continue" || action === "end";
}

export function turnFromEvent(event: AgentEvent): LastTurn {
  return event.type === "turn_end"
    ? { message: event.message, toolResults: event.toolResults }
    : { message: { role: "assistant", content: "" }, toolResults: [] };
}

export function streamErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return error instanceof Error ? error.message : String(error);
}

/** session/run 计费汇总；只统计带 usage 的 assistant 终态，错误与重试不重复计入。 */
export function usageSummaryFrom(messages: readonly AgentMessage[]): {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly durationMs: number;
  readonly responseId?: string;
  readonly requests: number;
  readonly errors: number;
} {
  const billable = messages.filter((message) => message.role === "assistant" && message.usage !== undefined);
  const usage = aggregateUsage(messages) ?? {};
  const numeric = (key: "inputTokens" | "outputTokens" | "totalTokens" | "durationMs"): number => {
    const value = usage[key];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  };
  return {
    inputTokens: numeric("inputTokens"),
    outputTokens: numeric("outputTokens"),
    totalTokens: numeric("totalTokens"),
    durationMs: numeric("durationMs"),
    ...(typeof usage.responseId === "string" ? { responseId: usage.responseId } : {}),
    requests: billable.length,
    errors: messages.filter((message) =>
      message.role === "assistant" && typeof message.content === "string" && message.content.startsWith("Error:")
    ).length,
  };
}

const TOOLS_DECLARATION = /^tools:\s*(.*)$/m;

/**
 * committed transcript 回放：system 事实只用于计算，不回灌 state.messages；
 * 对话事实与工具声明分别恢复，避免重开时重复注入 system/tool 声明。
 */
export function replayCommittedTranscript(messages: readonly AgentMessage[]): RestoredTranscript {
  const conversation: AgentMessage[] = [];
  let systemPrompt = "";
  let declaredTools: readonly string[] | undefined;
  for (const message of messages) {
    if (message.role === "system") {
      const fact = typeof message.content === "string" ? message.content : String(message.content ?? "");
      const declaration = fact.match(TOOLS_DECLARATION);
      if (declaration !== null) {
        declaredTools = (declaration[1] ?? "").split(",").map((name) => name.trim()).filter((name) => name.length > 0);
        const promptFact = fact.slice(0, declaration.index ?? 0).trim();
        if (promptFact.length > 0) systemPrompt = promptFact;
      } else if (fact.length > 0) {
        systemPrompt = fact;
      }
      continue;
    }
    conversation.push(message);
  }
  return { messages: conversation, systemPrompt, declaredTools };
}

/** 只读适配器：部分测试宿主提供仅含 append 的 SessionStore，投影缺失时按空 transcript 处理。 */
export function projectionMessages(store: SessionStore | undefined): readonly AgentMessage[] {
  const projection = store?.projection?.();
  return Array.isArray(projection?.messages) ? projection!.messages : [];
}

/**
 * 压缩后的 provider 请求以 surface 为权威视图：recap 节点投影成带 workspace URI 的 system 消息，
 * 已被替换的原块不再出现；未发生压缩时保持原 transcript 路径，零回归。
 */
export function projectCompactionMessages(
  messages: readonly AgentMessage[],
  entries: readonly SurfaceEntry[],
  maxOutputBytes?: number
): readonly AgentMessage[] {
  if (!entries.some((entry) => entry.kind === "recap")) return messages;
  return projectSurfaceEntries(entries, maxOutputBytes);
}
