import { fuzzyScore } from "./completion";
import { graphemeSafeTruncate } from "./paste";
import { slashCommandDescription, slashCommandLabel, type SlashCommand } from "./slash";

/** 文件候选：相对路径与类型标记，由宿主文件搜索返回（IF-05）。 */
export interface FileCandidate {
  readonly path: string;
  readonly kind: "file" | "directory";
}

/** 宿主文件搜索：同步或异步均可；未注入时文件补全为空态。 */
export type FileSearchFn = (
  query: string,
) => Promise<readonly FileCandidate[]> | readonly FileCandidate[];

/** 统一候选行：斜杠命令与文件补全共用同一渲染与选择状态机。 */
export interface CandidateItem {
  readonly id: string;
  readonly primary: string;
  readonly description?: string;
  readonly kind: "command" | "file" | "directory";
}

export interface MentionTrigger {
  /** 不含 @ 的查询串（可为空，表示刚键入 @）。 */
  readonly query: string;
  /** @ 在原文中的起始下标。 */
  readonly start: number;
  /** 查询串在原文中的结束下标（触发段末尾）。 */
  readonly end: number;
}

/**
 * 文件提及触发判定：取文本末尾最后一个空白分隔段，若段首为 @ 则构成触发。
 * 段内再次出现 @、或段首非 @ 时不触发；多行文本只看最后一行末段。
 */
export function findMentionTrigger(text: string): MentionTrigger | null {
  if (text.length === 0) return null;
  let start = text.length;
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--;
  if (text[start] !== "@") return null;
  const query = text.slice(start + 1);
  if (query.includes("@")) return null;
  return { query, start, end: text.length };
}

/** 命令候选转统一行。 */
export function toCommandCandidate(command: SlashCommand): CandidateItem {
  return {
    id: `/${command.name}`,
    primary: slashCommandLabel(command),
    description: slashCommandDescription(command),
    kind: "command",
  };
}

/** 文件候选转统一行：主列为 @相对路径，说明为类型名。 */
export function toFileCandidate(candidate: FileCandidate): CandidateItem {
  return {
    id: `@${candidate.path}`,
    primary: `@${candidate.path}`,
    description: candidate.kind === "directory" ? "目录" : "文件",
    kind: candidate.kind,
  };
}

/** 客户端兜底过滤：宿主返回全量时按模糊分排序，查询为空时保序不变。 */
export function filterFileCandidates(
  candidates: readonly FileCandidate[],
  query: string,
): readonly FileCandidate[] {
  if (query.length === 0) return candidates;
  return candidates
    .map((candidate) => ({ candidate, score: fuzzyScore(query, candidate.path) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.candidate.path.localeCompare(b.candidate.path))
    .map((entry) => entry.candidate);
}

/** 候选行版式：选中标记、主列截断与说明列对齐（与既有命令菜单行规格一致）。 */
export function formatCandidateRow(
  item: CandidateItem,
  isSelected: boolean,
  width: number,
): { readonly prefix: string; readonly primary: string; readonly spacing: string; readonly description: string } {
  const prefix = isSelected ? "→ " : "  ";
  if (item.description === undefined || width <= 40) {
    return { prefix, primary: item.primary, spacing: "", description: "" };
  }
  const primaryWidth = 32;
  const truncatedPrimary = graphemeSafeTruncate(item.primary, primaryWidth - 2);
  const available = Math.max(1, width - prefix.length - primaryWidth - 2);
  return {
    prefix,
    primary: truncatedPrimary,
    spacing: " ".repeat(Math.max(1, primaryWidth - truncatedPrimary.length)),
    description: graphemeSafeTruncate(item.description, available),
  };
}

/**
 * 文件搜索会话：序号守卫保证快速连打时只有最新查询的结果生效；
 * stale 为 true 表示结果已过期，调用方不应上屏。
 */
export function createMentionSearcher(searchFn: FileSearchFn | undefined) {
  let seq = 0;
  return async (
    query: string,
  ): Promise<{ readonly items: readonly FileCandidate[]; readonly stale: boolean }> => {
    const id = ++seq;
    if (searchFn === undefined) return { items: [], stale: false };
    try {
      const found = await searchFn(query);
      if (id !== seq) return { items: [], stale: true };
      return { items: filterFileCandidates(found, query), stale: false };
    } catch {
      return { items: [], stale: id !== seq };
    }
  };
}

/** 选中文件候选后的文本：替换 @查询段为 @路径加尾随空格，其余原文保留。 */
export function applyMentionCandidate(text: string, trigger: MentionTrigger, candidate: FileCandidate): string {
  return `${text.slice(0, trigger.start)}@${candidate.path} ${text.slice(trigger.end)}`;
}
