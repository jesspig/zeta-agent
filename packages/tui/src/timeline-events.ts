import type { AgentEvent, AgentMessage } from "@zeta-agent/agent";
import {
  initialTimelineEntries,
  messageText,
  thinkingText,
  type TimelineCompactionEntry,
  type TimelineEntry,
  type TimelineStatus,
  type TimelineToolEntry,
} from "./timeline";

export interface TimelineState {
  readonly entries: readonly TimelineEntry[];
  readonly status: TimelineStatus;
  readonly streamingId?: string;
  readonly seq: number;
}

export function createTimelineState(initialMessages: readonly AgentMessage[] = []): TimelineState {
  return {
    entries: initialTimelineEntries(initialMessages),
    status: "idle",
    seq: initialMessages.length,
  };
}

function nextId(state: TimelineState): { readonly id: string; readonly seq: number } {
  const seq = state.seq + 1;
  return { id: `e${seq}`, seq };
}

function replaceEntry(
  entries: readonly TimelineEntry[],
  id: string,
  update: (entry: TimelineEntry) => TimelineEntry,
): readonly TimelineEntry[] {
  return entries.map((entry) => (entry.id === id ? update(entry) : entry));
}

function isToolEntry(entry: TimelineEntry): entry is TimelineToolEntry {
  return entry.kind === "tool";
}

function toolDisplayId(entries: readonly TimelineEntry[], toolCallId: string): string {
  const count = entries.filter((e) => isToolEntry(e) && (e.toolCallId ?? e.id) === toolCallId).length;
  return count === 0 ? toolCallId : `${toolCallId}#${count + 1}`;
}

function runningToolIndex(entries: readonly TimelineEntry[], toolCallId: string): number {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry && isToolEntry(entry) && (entry.toolCallId ?? entry.id) === toolCallId && entry.status === "running") return i;
  }
  return -1;
}

/** 宿主推送的压缩事件：代理层的压缩进度经此进入转录。 */
interface CompactionHostEvent {
  readonly type: "compaction";
  readonly id: string;
  readonly phase: "queued" | "running" | "done" | "failed" | "cancelled";
  readonly summary?: string;
  readonly error?: string;
}

export type TuiTimelineEvent = AgentEvent | CompactionHostEvent;

export function applyTimelineEvent(state: TimelineState, event: TuiTimelineEvent): TimelineState {
  switch (event.type) {
    case "compaction": {
      const entry: TimelineCompactionEntry = {
        kind: "compaction",
        id: event.id,
        phase: event.phase,
        ...(event.summary !== undefined ? { summary: event.summary } : {}),
        ...(event.error !== undefined ? { error: event.error } : {}),
      };
      const existing = state.entries.some((item) => item.kind === "compaction" && item.id === event.id);
      return {
        ...state,
        entries: existing ? replaceEntry(state.entries, event.id, () => entry) : [...state.entries, entry],
      };
    }
    case "agent_start":
      return { ...state, status: "streaming" };

    case "agent_end": {
      const entries =
        state.entries.length === 0 && event.messages.length > 0
          ? initialTimelineEntries(event.messages)
          : state.entries
              .map((entry) =>
                entry.kind === "assistant" && entry.streaming ? { ...entry, streaming: false } : entry,
              )
              .filter(
                (entry) =>
                  !(
                    entry.kind === "assistant" &&
                    entry.text.trim().length === 0 &&
                    entry.thinking.trim().length === 0
                  ),
              );
      return { ...state, entries, status: "idle", streamingId: undefined };
    }

    case "turn_start":
      return { ...state, status: state.status === "idle" ? "streaming" : state.status };

    case "turn_end":
      return { ...state, status: state.streamingId ? "streaming" : "idle" };

    case "message_start": {
      if (event.message.role === "user") {
        const { id, seq } = nextId(state);
        return {
          ...state,
          seq,
          status: "streaming",
          entries: [...state.entries, { kind: "user", id, text: messageText(event.message) }],
        };
      }
      if (event.message.role === "assistant") {
        const { id, seq } = nextId(state);
        return {
          ...state,
          seq,
          status: "streaming",
          streamingId: id,
          entries: [
            ...state.entries,
            {
              kind: "assistant",
              id,
              text: messageText(event.message),
              thinking: thinkingText(event.message),
              streaming: true,
            },
          ],
        };
      }
      return state;
    }

    case "message_update": {
      if (event.message.role !== "assistant") return state;
      const text = messageText(event.message);
      const thinking = thinkingText(event.message);
      const targetId = state.streamingId;
      if (targetId !== undefined && state.entries.some((entry) => entry.id === targetId)) {
        return {
          ...state,
          status: "streaming",
          entries: replaceEntry(state.entries, targetId, (entry) =>
            entry.kind === "assistant" ? { ...entry, text, thinking, streaming: true } : entry,
          ),
        };
      }
      const { id, seq } = nextId(state);
      return {
        ...state,
        seq,
        status: "streaming",
        streamingId: id,
        entries: [...state.entries, { kind: "assistant", id, text, thinking, streaming: true }],
      };
    }

    case "message_end": {
      if (event.message.role === "user") {
        const text = messageText(event.message);
        const existing = [...state.entries].reverse().find((entry) => entry.kind === "user");
        if (existing?.kind === "user" && existing.text === text) return state;
        const { id, seq } = nextId(state);
        return { ...state, seq, entries: [...state.entries, { kind: "user", id, text }] };
      }
      if (event.message.role === "assistant") {
        const text = messageText(event.message);
        const thinking = thinkingText(event.message);
        const targetId = state.streamingId;
        if (targetId !== undefined && state.entries.some((entry) => entry.id === targetId)) {
          return {
            ...state,
            streamingId: undefined,
            entries: replaceEntry(state.entries, targetId, (entry) =>
              entry.kind === "assistant" ? { ...entry, text, thinking, streaming: false } : entry,
            ),
          };
        }
        const { id, seq } = nextId(state);
        return {
          ...state,
          seq,
          streamingId: undefined,
          entries: [...state.entries, { kind: "assistant", id, text, thinking, streaming: false }],
        };
      }
      return state;
    }

    case "tool_execution_start": {
      const index = runningToolIndex(state.entries, event.toolCallId);
      if (index >= 0) {
        return {
          ...state,
          status: "tool",
          entries: state.entries.map((entry, i) =>
            i === index && isToolEntry(entry)
              ? { ...entry, name: event.toolName, args: event.args, status: "running" }
              : entry,
          ),
        };
      }
      const id = toolDisplayId(state.entries, event.toolCallId);
      return {
        ...state,
        status: "tool",
        entries: [
          ...state.entries,
          { kind: "tool", id, toolCallId: event.toolCallId, name: event.toolName, args: event.args, status: "running" },
        ],
      };
    }

    case "tool_execution_update": {
      const index = runningToolIndex(state.entries, event.toolCallId);
      if (index < 0) return state;
      return {
        ...state,
        entries: state.entries.map((entry, i) =>
          i === index && isToolEntry(entry)
            ? {
                ...entry,
                args: entry.args ?? event.args,
                name: entry.name.length > 0 ? entry.name : event.toolName,
                partialResult: event.partialResult,
              }
            : entry,
        ),
      };
    }

    case "run_error":
      return state;
    case "tool_execution_end": {
      const index = runningToolIndex(state.entries, event.toolCallId);
      if (index < 0) {
        const alreadyDone = state.entries.some(
          (e) => isToolEntry(e) && (e.toolCallId ?? e.id) === event.toolCallId && e.status !== "running",
        );
        if (alreadyDone) return state;
        const id = toolDisplayId(state.entries, event.toolCallId);
        return {
          ...state,
          status: "streaming",
          entries: [
            ...state.entries,
            {
              kind: "tool",
              id,
              toolCallId: event.toolCallId,
              name: event.toolName,
              args: {},
              status: event.isError ? "error" : "done",
              result: event.result,
              durationMs: event.durationMs,
            },
          ],
        };
      }
      return {
        ...state,
        status: "streaming",
        entries: state.entries.map((entry, i) =>
          i === index && isToolEntry(entry)
            ? {
                ...entry,
                name: entry.name.length > 0 ? entry.name : event.toolName,
                status: event.isError ? "error" : "done",
                result: event.result,
                durationMs: event.durationMs,
              }
            : entry,
        ),
      };
    }

    default: {
      const exhaustive: never = event;
      void exhaustive;
      return state;
    }
  }
}
