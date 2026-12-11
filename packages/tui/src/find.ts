import type { TimelineDisplayEntry } from "./timeline";

/** 条目的可搜索文本：按种类拼接正文、思考、工具名与结果的文本投影。 */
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
    case "tool-group":
      return `${entry.label}\n${entry.tools.map((tool) => entrySearchText(tool)).join("\n")}`;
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

/** 查找命中下标（不区分大小写子串匹配）；空查询无命中。 */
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

/** 命中步进：环绕循环；无命中返回 -1。 */
export function stepFindHit(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  return ((current + delta) % count + count) % count;
}
