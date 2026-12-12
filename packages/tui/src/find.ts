import type { TimelineDisplayEntry } from "./timeline";

/**
 * 转录内查找。
 *
 * 两套投影并存：
 * - entrySearchText / findEntryIndices 是既有宽投影（含思考与工具），保持兼容；
 * - findableText / findMatches 是规格投影：只搜用户提示文本、助手文本部分与摘要，
 *   纯文本、大小写不敏感、忽略首尾空白。
 */

export function entrySearchText(entry: TimelineDisplayEntry): string {
  switch (entry.kind) {
    case "user":
      return entry.text;
    case "assistant":
      return `${entry.thinking}\n${entry.text}`;
    case "tool":
      return `${entry.name} ${safeStringify(entry.args)} ${safeStringify(entry.result ?? "")}`;
    case "notice":
      return entry.text;
    case "compaction":
      return `${entry.summary ?? ""}\n${entry.error ?? ""}`;
    case "tool-group":
      return `${entry.label}\n${entry.tools.map((tool) => entrySearchText(tool)).join("\n")}`;
    case "group":
      return entry.children.map((child) => entrySearchText(child)).join("\n");
  }
}

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

export function findEntryIndices(
  entries: readonly TimelineDisplayEntry[],
  query: string,
): readonly number[] {
  if (query.length === 0) return [];
  const needle = query.toLowerCase();
  const hits: number[] = [];
  entries.forEach((entry, index) => {
    if (entrySearchText(entry).toLowerCase().includes(needle)) hits.push(index);
  });
  return hits;
}

export function stepFindHit(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  return ((current + delta) % count + count) % count;
}

export interface FindRange {
  readonly start: number;
  readonly end: number;
}

export interface FindMatch {
  /** 显示条目下标。 */
  readonly entryIndex: number;
  /** 参与查找的最终显示文本。 */
  readonly text: string;
  /** 查询在该文本中的全部区间（大小写不敏感，按出现顺序、互不重叠）。 */
  readonly ranges: readonly FindRange[];
}

/** 查询归一化：只去首尾空白；大小写不敏感在比较时处理。 */
export function normalizeFindQuery(query: string): string {
  return query.trim();
}

/**
 * 条目参与查找的文本：用户提示文本、助手文本部分与压缩摘要；思考、工具、通知与分组不参与。
 * 返回 undefined 表示该条目不可搜索。
 */
export function findableText(entry: TimelineDisplayEntry): string | undefined {
  if (entry.kind === "user") return entry.text;
  if (entry.kind === "assistant") return entry.text;
  if (entry.kind === "compaction") return entry.summary;
  return undefined;
}

/** 文本中查询的全部区间；查询为空或未命中时为空数组。 */
export function findRanges(text: string, query: string): readonly FindRange[] {
  const needle = normalizeFindQuery(query).toLowerCase();
  if (needle.length === 0 || text.length === 0) return [];
  const haystack = text.toLowerCase();
  const ranges: FindRange[] = [];
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    ranges.push({ start: index, end: index + needle.length });
    from = index + needle.length;
  }
  return ranges;
}

/** 查找匹配集合：每个含命中的条目一项，附带命中区间。 */
export function findMatches(
  entries: readonly TimelineDisplayEntry[],
  query: string,
): readonly FindMatch[] {
  if (normalizeFindQuery(query).length === 0) return [];
  const out: FindMatch[] = [];
  entries.forEach((entry, entryIndex) => {
    const text = findableText(entry);
    if (text === undefined) return;
    const ranges = findRanges(text, query);
    if (ranges.length > 0) out.push({ entryIndex, text, ranges });
  });
  return out;
}

export interface FindOccurrence {
  readonly entryIndex: number;
  readonly text: string;
  readonly range: FindRange;
  readonly ordinal: number;
}

/** 展开为逐次出现的匹配序列：计数与当前项都以出现次数为单位。 */
export function findOccurrences(
  entries: readonly TimelineDisplayEntry[],
  query: string,
): readonly FindOccurrence[] {
  const out: FindOccurrence[] = [];
  for (const match of findMatches(entries, query)) {
    for (const range of match.ranges) {
      out.push({ entryIndex: match.entryIndex, text: match.text, range, ordinal: out.length });
    }
  }
  return out;
}

/**
 * 查询变化后是否重置当前项：仅大小写或首尾空白不同时保持；
 * 匹配集合可能变化时（文本内容不同）重置到第一个匹配。
 */
export function shouldResetFindHit(previousQuery: string, nextQuery: string): boolean {
  return normalizeFindQuery(previousQuery).toLowerCase() !== normalizeFindQuery(nextQuery).toLowerCase();
}

/** 计数显示：无查询为空；有查询无匹配为“无匹配”；否则“当前/总数”。 */
export function findCountLabel(query: string, current: number, total: number): string {
  if (normalizeFindQuery(query).length === 0) return "";
  if (total <= 0) return "无匹配";
  const clamped = Math.min(Math.max(current, 0), total - 1);
  return `${clamped + 1}/${total}`;
}

/** 当前匹配与其它匹配使用不同高亮 token；无匹配时不高亮。 */
export function findHighlightToken(isCurrent: boolean): "warning" | "accent" {
  return isCurrent ? "warning" : "accent";
}
