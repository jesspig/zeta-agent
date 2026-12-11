import { fuzzyScore, rankCompletions } from "./completion";
import { graphemeSafeTruncate } from "./paste";
import { slashCommandDescription, slashCommandLabel, type SlashCommand } from "./slash";

export interface FileCandidate {
  readonly path: string;
  readonly kind: "file" | "directory";
}

export type FileSearchFn = (
  query: string,
) => Promise<readonly FileCandidate[]> | readonly FileCandidate[];

export type CandidateKind = "command" | "file" | "directory" | "agent" | "skill" | "reference";

export interface CandidateItem {
  readonly id: string;
  readonly primary: string;
  readonly description?: string;
  readonly kind: CandidateKind;
  /** 命令声明参数时，回车只插入命令名并等待参数。 */
  readonly argumentHint?: string;
  /** 最近使用目录可被删除。 */
  readonly recent?: boolean;
}

export interface MentionTrigger {
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export function findMentionTrigger(text: string): MentionTrigger | null {
  if (text.length === 0) return null;
  let start = text.length;
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--;
  if (text[start] !== "@") return null;
  const query = text.slice(start + 1);
  if (query.includes("@")) return null;
  return { query, start, end: text.length };
}

export function toCommandCandidate(command: SlashCommand): CandidateItem {
  return {
    id: `/${command.name}`,
    primary: slashCommandLabel(command),
    description: slashCommandDescription(command),
    kind: "command",
    argumentHint: command.argumentHint,
  };
}

export function toFileCandidate(candidate: FileCandidate): CandidateItem {
  return {
    id: `@${candidate.path}`,
    primary: `@${candidate.path}`,
    description: candidate.kind === "directory" ? "目录" : "文件",
    kind: candidate.kind,
  };
}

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

export function createMentionSearcher(searchFn: FileSearchFn | undefined) {
  let seq = 0;
  return async (
    query: string,
  ): Promise<{ readonly items: readonly FileCandidate[]; readonly stale: boolean; readonly failed: boolean }> => {
    const id = ++seq;
    if (searchFn === undefined) return { items: [], stale: false, failed: false };
    try {
      const found = await searchFn(query);
      if (id !== seq) return { items: [], stale: true, failed: false };
      return { items: filterFileCandidates(found, query), stale: false, failed: false };
    } catch {
      return { items: [], stale: id !== seq, failed: id === seq };
    }
  };
}

export function applyMentionCandidate(text: string, trigger: MentionTrigger, candidate: FileCandidate): string {
  return `${text.slice(0, trigger.start)}@${candidate.path} ${text.slice(trigger.end)}`;
}

export interface MentionSources {
  readonly skills?: readonly string[];
  readonly references?: readonly { readonly name: string; readonly hidden?: boolean }[];
  readonly agents?: readonly { readonly name: string; readonly hidden?: boolean; readonly primary?: boolean }[];
  readonly files?: readonly FileCandidate[];
}

export interface MentionQuery {
  readonly query: string;
  readonly lineRange?: { readonly start: number; readonly end?: number };
}

/** 拆分 @ 查询中的行号后缀：file.ts#12 或 file.ts#12-34；结束行不大于起始行时忽略。 */
export function parseMentionQuery(trigger: MentionTrigger): MentionQuery {
  const match = /^(.*?)#(\d+)(?:-(\d+))?$/.exec(trigger.query);
  if (match === null) return { query: trigger.query };
  const start = Number(match[2]);
  const rawEnd = match[3] === undefined ? undefined : Number(match[3]);
  const end = rawEnd !== undefined && rawEnd > start ? rawEnd : undefined;
  return { query: match[1] ?? "", lineRange: { start, end } };
}

function toNamedCandidate(
  kind: "agent" | "skill" | "reference",
  name: string,
): CandidateItem {
  const description = kind === "skill" ? "技能" : kind === "agent" ? "代理" : "引用";
  return { id: `@${name}`, primary: `@${name}`, description, kind };
}

/** 提及候选来源顺序：技能 → 引用别名 → 代理 → 文件。 */
export function mergeMentionCandidates(sources: MentionSources): readonly CandidateItem[] {
  const items: CandidateItem[] = [];
  for (const skill of sources.skills ?? []) items.push(toNamedCandidate("skill", skill));
  for (const reference of sources.references ?? []) {
    if (reference.hidden === true) continue;
    items.push(toNamedCandidate("reference", reference.name));
  }
  for (const agent of sources.agents ?? []) {
    if (agent.hidden === true || agent.primary === false) continue;
    items.push(toNamedCandidate("agent", agent.name));
  }
  for (const file of sources.files ?? []) items.push(toFileCandidate(file));
  return items;
}

const GROUP_ORDER: Readonly<Record<CandidateKind, number>> = {
  skill: 0,
  reference: 1,
  agent: 2,
  file: 3,
  directory: 3,
  command: 4,
};

/**
 * 过滤提及候选：命名候选取模糊命中并按分数排序；文件候选保持服务端顺序，
 * 只做截断（最多 20 条）。
 */
export function filterMentionCandidates(
  items: readonly CandidateItem[],
  query: string,
  fileLimit = 20,
): readonly CandidateItem[] {
  const groups = new Map<CandidateKind, CandidateItem[]>();
  for (const item of items) {
    const list = groups.get(item.kind) ?? [];
    list.push(item);
    groups.set(item.kind, list);
  }
  const result: CandidateItem[] = [];
  for (const kind of Object.keys(GROUP_ORDER) as CandidateKind[]) {
    const list = groups.get(kind);
    if (list === undefined) continue;
    if (kind === "file" || kind === "directory") {
      const kept = query.length === 0 ? list : list.filter((item) => fuzzyScore(query, item.id.slice(1)) >= 0);
      result.push(...kept.slice(0, fileLimit));
      continue;
    }
    if (kind === "command") continue;
    const byName = new Map(list.map((item) => [item.id.slice(1), item]));
    const ranked = rankCompletions(query, list.map((item) => item.id.slice(1)));
    for (const name of ranked) {
      const item = byName.get(name);
      if (item !== undefined) result.push(item);
    }
  }
  return result;
}

/** 目录补全触发：/cd 后跟空白并继续输入。 */
export function findDirectoryTrigger(text: string): { readonly query: string } | null {
  const match = /^\/cd[ \t]+([^\n]*)$/.exec(text);
  return match === null ? null : { query: match[1] ?? "" };
}

/** 目录候选：查询为空时先列最近目录（最多 10，最新在前），再列子目录并去重。 */
export function createDirectoryCandidates(options: {
  readonly recent: readonly string[];
  readonly subdirectories: readonly string[];
  readonly query: string;
  readonly maxRecent?: number;
}): readonly CandidateItem[] {
  const seen = new Set<string>();
  const items: CandidateItem[] = [];
  const push = (path: string, recent: boolean): void => {
    const normalized = path.replace(/[\\/]+$/, "");
    if (normalized.length === 0 || seen.has(normalized)) return;
    seen.add(normalized);
    items.push({ id: `@${normalized}`, primary: normalized, kind: "directory", recent });
  };
  if (options.query.length === 0) {
    for (const path of options.recent.slice(0, options.maxRecent ?? 10)) push(path, true);
  }
  const query = options.query.toLowerCase();
  for (const path of options.subdirectories) {
    if (query.length === 0 || path.toLowerCase().includes(query)) push(path, false);
  }
  return items;
}

/** 从文本中移除已有的 @路径 芯片（含尾随空格），返回新文本与是否移除。 */
export function removeMentionChip(text: string, path: string): { readonly text: string; readonly removed: boolean } {
  const pattern = new RegExp(`(^|\\s)@${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}#?\\d*(?:-\\d+)? ?`);
  const next = text.replace(pattern, (_whole, prefix: string) => prefix);
  return { text: next, removed: next !== text };
}

export interface ApplyMentionOptions {
  readonly lineRange?: { readonly start: number; readonly end?: number };
}

/** 应用提及芯片：技能不重复插入；同一文件地址先去重（移动原芯片）再插入。 */
export function applyMentionChip(
  text: string,
  trigger: MentionTrigger,
  candidate: { readonly path: string; readonly kind?: CandidateKind },
  options: ApplyMentionOptions = {},
): { readonly text: string; readonly moved: boolean; readonly duplicate: boolean } {
  const chip = `@${candidate.path}`;
  if (candidate.kind === "skill" && text.includes(chip)) {
    return { text, moved: false, duplicate: true };
  }
  const range = options.lineRange;
  const suffix = range === undefined ? "" : `#${range.start}${range.end === undefined ? "" : `-${range.end}`}`;
  const escaped = candidate.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|\\s)@${escaped}#?\\d*(?:-\\d+)? ?`, "g");
  let removeStart = -1;
  let removeEnd = -1;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const start = match.index + (match[1]?.length ?? 0);
    const end = match.index + match[0].length;
    if (end <= trigger.start || start >= trigger.end) {
      removeStart = start;
      removeEnd = end;
      break;
    }
  }
  const base = removeStart < 0 ? text : text.slice(0, removeStart) + text.slice(removeEnd);
  const shift = removeStart >= 0 && removeStart < trigger.start ? removeEnd - removeStart : 0;
  const insertAt = trigger.start - shift;
  const tail = base.slice(trigger.end - shift);
  const needsSpace = !/^\s/.test(tail);
  return {
    text: `${base.slice(0, insertAt)}${chip}${suffix}${needsSpace ? " " : ""}${tail}`,
    moved: removeStart >= 0,
    duplicate: false,
  };
}
