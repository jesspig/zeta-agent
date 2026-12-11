import {
  aggregateUsage,
  projectSurfaceEntries,
  type AgentMessage,
  type LoopDecision,
  type SurfaceEntry,
} from "@zeta-agent/agent-framework";
import type { SessionStore } from "../session/store";
import { isAgentErrorMessage } from "./types.stream";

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

export function streamErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return error instanceof Error ? error.message : String(error);
}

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
    errors: messages.filter(isAgentErrorMessage).length,
  };
}

const TOOLS_DECLARATION = /^tools:\s*(.*)$/m;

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

export function projectionMessages(store: SessionStore | undefined): readonly AgentMessage[] {
  const projection = store?.projection?.();
  return Array.isArray(projection?.messages) ? projection!.messages : [];
}

export function projectCompactionMessages(
  messages: readonly AgentMessage[],
  entries: readonly SurfaceEntry[],
  maxOutputBytes?: number
): readonly AgentMessage[] {
  if (!entries.some((entry) => entry.kind === "recap")) return messages;
  return projectSurfaceEntries(entries, maxOutputBytes);
}
