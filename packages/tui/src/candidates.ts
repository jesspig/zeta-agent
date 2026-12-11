import { fuzzyScore } from "./completion";
import { graphemeSafeTruncate } from "./paste";
import { slashCommandDescription, slashCommandLabel, type SlashCommand } from "./slash";

export interface FileCandidate {
  readonly path: string;
  readonly kind: "file" | "directory";
}

export type FileSearchFn = (
  query: string,
) => Promise<readonly FileCandidate[]> | readonly FileCandidate[];

export interface CandidateItem {
  readonly id: string;
  readonly primary: string;
  readonly description?: string;
  readonly kind: "command" | "file" | "directory";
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

export function applyMentionCandidate(text: string, trigger: MentionTrigger, candidate: FileCandidate): string {
  return `${text.slice(0, trigger.start)}@${candidate.path} ${text.slice(trigger.end)}`;
}
