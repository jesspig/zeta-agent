import { defaultGroupExpanded, type DetailLevel, type TimelineDisplayEntry } from "../timeline";
import { estimateTextHeight } from "./virtual-list";

/** 分组是否展开：显式切换优先，其次按详细度默认值。 */
export function isExpandedGroup(
  entry: TimelineDisplayEntry,
  expanded: ReadonlySet<string>,
  detail: DetailLevel,
): boolean {
  if (entry.kind === "group") return expanded.has(entry.id) || defaultGroupExpanded(detail, entry.group);
  if (entry.kind === "tool-group") return expanded.has(entry.id) || defaultGroupExpanded(detail, entry.group ?? "tool");
  return false;
}

/** 行高估算：折叠分组按一个摘要块计，展开后按子项累加。 */
export function estimateEntryHeight(
  entry: TimelineDisplayEntry,
  width: number,
  isExpanded: (entry: TimelineDisplayEntry) => boolean,
): number {
  if (entry.kind === "group") {
    if (isExpanded(entry)) {
      return entry.children.reduce((sum, child) => sum + estimateEntryHeight(child, width, isExpanded), 0) + 3;
    }
    return 3;
  }
  if (entry.kind === "tool-group") {
    if (isExpanded(entry)) {
      return entry.tools.reduce((sum, tool) => sum + estimateEntryHeight(tool, width, isExpanded), 0) + 3;
    }
    return 3;
  }
  const text = entry.kind === "tool" ? `${entry.name} ${JSON.stringify(entry.args ?? {})}` : JSON.stringify(entry);
  const chrome = entry.kind === "user" || entry.kind === "tool" ? 3 : 1;
  return estimateTextHeight(text, width) + chrome;
}
