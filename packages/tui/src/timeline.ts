import type { AgentEvent, AgentMessage } from "@zeta-agent/agent";


export type TimelineStatus = "idle" | "streaming" | "tool";

export interface TimelineUserEntry {
  readonly kind: "user";
  readonly id: string;
  readonly text: string;
  /** 消息时间戳（毫秒）；来源不提供时省略，时间线按序号呈现。 */
  readonly at?: number;
}

export interface TimelineAssistantEntry {
  readonly kind: "assistant";
  readonly id: string;
  readonly text: string;
  readonly thinking: string;
  readonly streaming: boolean;
}

export interface TimelineToolEntry {
  readonly kind: "tool";
  readonly id: string;
  readonly toolCallId?: string;
  readonly name: string;
  readonly args: unknown;
  readonly status: "running" | "done" | "error";
  readonly result?: unknown;
  readonly partialResult?: unknown;
  readonly durationMs?: number;
}

export interface TimelineNoticeEntry {
  readonly kind: "notice";
  readonly id: string;
  readonly tone: "muted" | "warning" | "error" | "success";
  readonly text: string;
  readonly atIndex?: number;
}

export function mergeNotices(
  entries: readonly TimelineEntry[],
  notices: readonly TimelineNoticeEntry[],
): readonly TimelineEntry[] {
  if (notices.length === 0) return entries;
  const out: TimelineEntry[] = [...entries];
  const ordered = notices
    .map((notice, index) => ({ notice, index, at: notice.atIndex ?? entries.length }))
    .sort((a, b) => a.at - b.at || a.index - b.index);
  let offset = 0;
  for (const { notice, at } of ordered) {
    const position = Math.min(at + offset, out.length);
    out.splice(position, 0, notice);
    offset++;
  }
  return out;
}

export interface TimelineCompactionEntry {
  readonly kind: "compaction";
  readonly id: string;
  /** 排队占位、运行中、完成、失败或已取消。 */
  readonly phase: "queued" | "running" | "done" | "failed" | "cancelled";
  readonly summary?: string;
  readonly error?: string;
}

export type TimelineEntry =
  | TimelineUserEntry
  | TimelineAssistantEntry
  | TimelineToolEntry
  | TimelineNoticeEntry
  | TimelineCompactionEntry;

export interface TimelineToolGroupEntry {
  readonly kind: "tool-group";
  readonly id: string;
  /** 探索类工具（读取、搜索、抓取）归为 explore，其余为 tool。 */
  readonly group?: "tool" | "explore";
  readonly toolIds: readonly string[];
  readonly tools: readonly TimelineToolEntry[];
  readonly label: string;
  readonly count: number;
  readonly durationMs: number;
  readonly hasError: boolean;
  readonly running: boolean;
}

export type TimelineGroupKind = "activity" | "thinking" | "instruction";

/** 活动、思考与指令分组：成员按原顺序嵌套，可再含工具组。 */
export interface TimelineGroupEntry {
  readonly kind: "group";
  readonly id: string;
  readonly group: TimelineGroupKind;
  readonly children: readonly TimelineDisplayEntry[];
  readonly label: string;
  readonly count: number;
  readonly durationMs: number;
  readonly hasError: boolean;
  readonly running: boolean;
}

export type TimelineDisplayEntry = TimelineEntry | TimelineToolGroupEntry | TimelineGroupEntry;

export type DetailLevel = "low" | "medium" | "high";

export interface GroupTimelineOptions {
  /** 分组功能开关；关闭时成员逐条渲染（G-08）。 */
  readonly grouping?: boolean;
  /** 详细度档位；低档把非文本助手部分包进活动分组。 */
  readonly detail?: DetailLevel;
  /** 思考显示模式；隐藏时思考分组折叠为摘要。 */
  readonly thinkingVisible?: boolean;
}

const EXPLORE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read", "grep", "find", "ls", "glob", "search", "web_fetch", "web_search", "fetch", "list",
]);

/** 提问类工具永远独立成行，不进入分组（G-02）。 */
const STANDALONE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "question", "ask", "ask_user", "ask_user_question", "permission", "approval",
]);

function groupLabel(run: readonly TimelineToolEntry[]): string {
  const counts = new Map<string, number>();
  for (const tool of run) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  return [...counts.entries()].map(([name, n]) => `${name} ×${n}`).join(" · ");
}

/** 分组头摘要只统计已完成成员；有运行中成员时以首个运行项的状态文字呈现（G-04）。 */
function toolGroupLabel(run: readonly TimelineToolEntry[]): string {
  const running = run.find((tool) => tool.status === "running");
  if (running === undefined) return groupLabel(run);
  const completed = groupLabel(run.filter((tool) => tool.status !== "running"));
  return completed.length === 0 ? `${running.name} 运行中` : `${running.name} 运行中 · ${completed}`;
}

function makeToolGroup(run: readonly TimelineToolEntry[]): TimelineToolGroupEntry {
  const explore = run.every((tool) => EXPLORE_TOOL_NAMES.has(tool.name));
  return {
    kind: "tool-group",
    id: `group-${run[0]!.id}`,
    group: explore ? "explore" : "tool",
    toolIds: run.map((tool) => tool.id),
    tools: [...run],
    label: toolGroupLabel(run),
    count: run.length,
    durationMs: run.reduce((sum, tool) => sum + (tool.durationMs ?? 0), 0),
    hasError: run.some((tool) => tool.status === "error"),
    running: run.some((tool) => tool.status === "running"),
  };
}

function groupTools(entries: readonly TimelineEntry[]): readonly TimelineDisplayEntry[] {
  const out: TimelineDisplayEntry[] = [];
  let run: TimelineToolEntry[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    if (run.length === 1) out.push(run[0]!);
    else out.push(makeToolGroup(run));
    run = [];
  };
  for (const entry of entries) {
    if (entry.kind === "tool" && !STANDALONE_TOOL_NAMES.has(entry.name)) {
      run.push(entry);
    } else {
      flush();
      out.push(entry);
    }
  }
  flush();
  return out;
}

function isThinkingOnly(entry: TimelineDisplayEntry): entry is TimelineAssistantEntry {
  return entry.kind === "assistant" && entry.thinking.trim().length > 0 && entry.text.trim().length === 0;
}

function thinkingGroup(children: readonly TimelineAssistantEntry[]): TimelineGroupEntry {
  const first = children[0]!;
  const summary = first.thinking.split("\n").map((line) => line.trim()).find((line) => line.length > 0) ?? "Thinking...";
  return {
    kind: "group",
    id: `thinking-${first.id}`,
    group: "thinking",
    children,
    label: children.length > 1 ? `${summary}（${children.length} 段）` : summary,
    count: children.length,
    durationMs: 0,
    hasError: false,
    running: children.some((child) => child.streaming),
  };
}

function groupThinking(entries: readonly TimelineDisplayEntry[]): readonly TimelineDisplayEntry[] {
  const out: TimelineDisplayEntry[] = [];
  let run: TimelineAssistantEntry[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    out.push(thinkingGroup(run));
    run = [];
  };
  for (const entry of entries) {
    if (isThinkingOnly(entry)) run.push(entry);
    else {
      flush();
      out.push(entry);
    }
  }
  flush();
  return out;
}

function activityMember(entry: TimelineDisplayEntry): boolean {
  if (entry.kind === "tool" || entry.kind === "tool-group") return true;
  if (entry.kind === "group" && entry.group === "thinking") return true;
  return isThinkingOnly(entry);
}

function activityGroup(children: readonly TimelineDisplayEntry[]): TimelineGroupEntry {
  const tools = children.flatMap((child): readonly TimelineToolEntry[] =>
    child.kind === "tool" ? [child] : child.kind === "tool-group" ? child.tools : [],
  );
  const thinking = children.filter((child) => child.kind === "group" && child.group === "thinking").length;
  const parts: string[] = [];
  if (tools.length > 0) parts.push(groupLabel(tools));
  if (thinking > 0) parts.push(`思考 ×${thinking}`);
  return {
    kind: "group",
    id: `activity-${children[0]!.id}`,
    group: "activity",
    children,
    label: parts.join(" · ") || "活动",
    count: children.length,
    durationMs: tools.reduce((sum, tool) => sum + (tool.durationMs ?? 0), 0),
    hasError: tools.some((tool) => tool.status === "error"),
    running: tools.some((tool) => tool.status === "running") || children.some((child) => child.kind === "group" && child.running),
  };
}

function groupActivity(entries: readonly TimelineDisplayEntry[]): readonly TimelineDisplayEntry[] {
  const out: TimelineDisplayEntry[] = [];
  let run: TimelineDisplayEntry[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    out.push(activityGroup(run));
    run = [];
  };
  for (const entry of entries) {
    if (activityMember(entry)) run.push(entry);
    else {
      flush();
      out.push(entry);
    }
  }
  flush();
  return out;
}

/**
 * 消息到显示条目的投影：先按工具合并，再按详细度组织分组。
 * 不传选项时保持既有行为（只做工具合并）。
 */
export function groupTimelineEntries(
  entries: readonly TimelineEntry[],
  options: GroupTimelineOptions = {},
): readonly TimelineDisplayEntry[] {
  const grouping = options.grouping ?? true;
  if (!grouping) return entries;
  const detail = options.detail ?? "medium";
  let display = groupTools(entries);
  display = groupThinking(display);
  if (detail === "low") display = groupActivity(display);
  return display;
}

/** 分组默认展开规则：高档默认展开探索与指令，活动与思考保持折叠。 */
export function defaultGroupExpanded(detail: DetailLevel, group: TimelineGroupKind | "tool" | "explore"): boolean {
  if (detail !== "high") return false;
  return group === "instruction" || group === "explore";
}

/** 一个显示条目占用的挂载单位：折叠分组算一个，展开后按子项逐个计（S-02）。 */
export function mountUnits(entry: TimelineDisplayEntry, expanded: ReadonlySet<string>): number {
  if (entry.kind === "group" && expanded.has(entry.id)) {
    return 1 + entry.children.reduce((sum, child) => sum + mountUnits(child, expanded), 0);
  }
  if (entry.kind === "tool-group" && expanded.has(entry.id)) {
    return 1 + entry.tools.length;
  }
  return 1;
}

/** 显示条目的全部可展开分组 id，按出现顺序。 */
export function expandableGroupIds(entries: readonly TimelineDisplayEntry[]): readonly string[] {
  const out: string[] = [];
  const visit = (entry: TimelineDisplayEntry): void => {
    if (entry.kind === "group") {
      out.push(entry.id);
      entry.children.forEach(visit);
    } else if (entry.kind === "tool-group") {
      out.push(entry.id);
    }
  };
  entries.forEach(visit);
  return out;
}



export function initialTimelineEntries(messages: readonly AgentMessage[]): readonly TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let seq = 0;
  for (const message of messages) {
    if (message.role === "user") {
      entries.push({ kind: "user", id: `e${++seq}`, text: messageText(message) });
    } else if (message.role === "assistant") {
      entries.push({
        kind: "assistant",
        id: `e${++seq}`,
        text: messageText(message),
        thinking: thinkingText(message),
        streaming: false,
      });
    } else if (message.role === "toolResult") {
      const text = messageText(message);
      if (text.length > 0) {
        entries.push({ kind: "notice", id: `e${++seq}`, tone: "muted", text });
      }
    }
  }
  return entries;
}

export function messageText(message: AgentMessage | { readonly content?: unknown }): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (content === null || content === undefined) return "";
  if (typeof content === "object") {
    if (Array.isArray(content)) {
      return content
        .map((block) => {
          if (typeof block === "string") return block;
          if (typeof block === "object" && block !== null) {
            const entry = block as { readonly type?: unknown; readonly text?: unknown };
            if (entry.type === "thinking" || entry.type === "reasoning") return "";
            if (typeof entry.text === "string") return entry.text;
          }
          return "";
        })
        .join("");
    }
    const record = content as { readonly type?: unknown; readonly text?: unknown; readonly content?: unknown };
    if (typeof record.text === "string") return record.text;
    if (typeof record.content === "string") return record.content;
    if (Array.isArray(record.content)) {
      return record.content
        .map((block) => {
          if (typeof block === "string") return block;
          if (typeof block === "object" && block !== null) {
            const entry = block as { readonly type?: unknown; readonly text?: unknown };
            if (entry.type === "thinking" || entry.type === "reasoning") return "";
            if (typeof entry.text === "string") return entry.text;
          }
          return "";
        })
        .join("");
    }
    try {
      return JSON.stringify(content);
    } catch {
      return String(content);
    }
  }
  return String(content);
}

export function thinkingText(message: AgentMessage | { readonly thinking?: unknown; readonly content?: unknown }): string {
  const extended = message as { readonly thinking?: unknown };
  if (typeof extended.thinking === "string" && extended.thinking.length > 0) return extended.thinking;
  const content = message.content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block !== "object" || block === null) return "";
        const record = block as { readonly type?: unknown; readonly thinking?: unknown; readonly text?: unknown };
        if (record.type !== "thinking" && record.type !== "reasoning") return "";
        if (typeof record.thinking === "string") return record.thinking;
        return typeof record.text === "string" ? record.text : "";
      })
      .filter((part) => part.length > 0)
      .join("\n\n");
  }
  if (typeof content === "object" && content !== null) {
    const record = content as { readonly type?: unknown; readonly thinking?: unknown; readonly text?: unknown };
    if (record.type === "thinking" && typeof record.text === "string") return record.text;
    if (typeof record.thinking === "string") return record.thinking;
  }
  return "";
}


export { applyTimelineEvent, createTimelineState } from "./timeline-events";
export type { TimelineState } from "./timeline-events";
