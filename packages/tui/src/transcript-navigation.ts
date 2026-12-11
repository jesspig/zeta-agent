/**
 * 转录导航：消息投影、上一条/下一条、用户消息专用导航、首末与时间线条目。
 *
 * 只有存在可见正文的消息参与导航：用户消息要求非空文本，
 * 助手消息要求至少一个非空文本部分；分组、工具与通知不算消息。
 */
import type { DetailLevel, TimelineDisplayEntry } from "./timeline";

export type { DetailLevel };

export const DETAIL_LEVELS: readonly DetailLevel[] = ["low", "medium", "high"] as const;

/** 低 → 中 → 高 → 低。 */
export function cycleDetailLevel(level: DetailLevel): DetailLevel {
  const index = DETAIL_LEVELS.indexOf(level);
  return DETAIL_LEVELS[(index + 1) % DETAIL_LEVELS.length]!;
}

export function detailLevelLabel(level: DetailLevel): string {
  return level === "low" ? "低" : level === "medium" ? "中" : "高";
}

function hasVisibleBody(entry: TimelineDisplayEntry): boolean {
  if (entry.kind === "user") return entry.text.trim().length > 0;
  if (entry.kind === "assistant") return entry.text.trim().length > 0;
  return false;
}

export function isNavigableMessage(entry: TimelineDisplayEntry): boolean {
  return hasVisibleBody(entry);
}

export function isUserMessage(entry: TimelineDisplayEntry): entry is Extract<TimelineDisplayEntry, { kind: "user" }> {
  return entry.kind === "user" && entry.text.trim().length > 0;
}

/** 可导航消息的条目下标，升序。 */
export function navigableMessageIndices(entries: readonly TimelineDisplayEntry[]): readonly number[] {
  const out: number[] = [];
  entries.forEach((entry, index) => {
    if (isNavigableMessage(entry)) out.push(index);
  });
  return out;
}

export function userMessageIndices(entries: readonly TimelineDisplayEntry[]): readonly number[] {
  const out: number[] = [];
  entries.forEach((entry, index) => {
    if (isUserMessage(entry)) out.push(index);
  });
  return out;
}

/**
 * 从 from 出发取下一个或上一个候选，不循环：到达首末时保持原位（返回 undefined）。
 * from 为 -1 表示从视口上方之外开始。
 */
export function stepIndex(
  candidates: readonly number[],
  from: number,
  direction: -1 | 1,
): number | undefined {
  if (direction === 1) return candidates.find((index) => index > from);
  let previous: number | undefined;
  for (const index of candidates) {
    if (index >= from) break;
    previous = index;
  }
  return previous;
}

export function nextMessageIndex(
  entries: readonly TimelineDisplayEntry[],
  from: number,
): number | undefined {
  return stepIndex(navigableMessageIndices(entries), from, 1);
}

export function previousMessageIndex(
  entries: readonly TimelineDisplayEntry[],
  from: number,
): number | undefined {
  return stepIndex(navigableMessageIndices(entries), from, -1);
}

export function nextUserMessageIndex(
  entries: readonly TimelineDisplayEntry[],
  from: number,
): number | undefined {
  return stepIndex(userMessageIndices(entries), from, 1);
}

export function previousUserMessageIndex(
  entries: readonly TimelineDisplayEntry[],
  from: number,
): number | undefined {
  return stepIndex(userMessageIndices(entries), from, -1);
}

export function firstMessageIndex(entries: readonly TimelineDisplayEntry[]): number | undefined {
  return navigableMessageIndices(entries)[0];
}

export function lastMessageIndex(entries: readonly TimelineDisplayEntry[]): number | undefined {
  const all = navigableMessageIndices(entries);
  return all[all.length - 1];
}

/** 最近一条有非空文本的用户消息；没有时保持不变（undefined）。 */
export function lastUserMessageIndex(entries: readonly TimelineDisplayEntry[]): number | undefined {
  const all = userMessageIndices(entries);
  return all[all.length - 1];
}

export interface TimelineItem {
  readonly entryIndex: number;
  readonly id: string;
  readonly text: string;
  readonly summary: string;
  readonly at?: number;
}

export const TIMELINE_SUMMARY_LIMIT = 80;

/** 单行摘要：折叠空白，超长截断。 */
export function summarizeMessage(text: string, limit = TIMELINE_SUMMARY_LIMIT): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, Math.max(0, limit - 1))}…`;
}

/** 时间线：全部用户消息，最新在前。 */
export function userTimelineItems(entries: readonly TimelineDisplayEntry[]): readonly TimelineItem[] {
  const out: TimelineItem[] = [];
  entries.forEach((entry, index) => {
    if (!isUserMessage(entry)) return;
    out.push({
      entryIndex: index,
      id: entry.id,
      text: entry.text,
      summary: summarizeMessage(entry.text),
      at: entry.at,
    });
  });
  return out.reverse();
}

/** 时间线可搜索过滤：大小写不敏感，空查询返回全部。 */
export function filterTimelineItems(
  items: readonly TimelineItem[],
  query: string,
): readonly TimelineItem[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return items;
  return items.filter((item) => item.text.toLowerCase().includes(needle));
}
