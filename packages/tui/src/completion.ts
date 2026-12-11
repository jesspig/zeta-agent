export interface CompletionProvider {
  complete(prefix: string): Promise<readonly string[]>;
}

export interface CompletionResult {
  readonly items: readonly string[];
  readonly stale: boolean;
}

type CompletionProviders = Readonly<Record<string, CompletionProvider>>;

export function fuzzyScore(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  let score = 0;
  let index = 0;
  for (const char of q) {
    const found = c.indexOf(char, index);
    if (found === -1) return -1;
    score += found === index ? 3 : 1;
    index = found + 1;
  }
  if (c.startsWith(q)) score += 5;
  return score;
}

export function createCompletion(providers: CompletionProviders) {
  const generations = new Map<string, number>();

  return {
    async complete(prefix: string, source: string): Promise<CompletionResult> {
      const current = (generations.get(source) ?? 0) + 1;
      generations.set(source, current);
      const provider = providers[source];
      if (!provider) return { items: [], stale: false };
      const items = await provider.complete(prefix);
      if (current !== generations.get(source)) return { items: [], stale: true };
      const ranked = [...items].sort((a, b) => {
        const scoreA = fuzzyScore(prefix, a);
        const scoreB = fuzzyScore(prefix, b);
        return scoreB - scoreA;
      });
      return { items: ranked, stale: false };
    },
    fuzzy(query: string, candidates: readonly string[]): readonly string[] {
      return [...candidates]
        .filter((candidate) => fuzzyScore(query, candidate) >= 0)
        .sort((a, b) => fuzzyScore(query, b) - fuzzyScore(query, a));
    },
  };
}

interface RankOptions {
  readonly limit?: number;
  /** 保持输入顺序（文件候选已由服务端排序，不再二次打乱）。 */
  readonly preserveOrder?: boolean;
}

/** 候选排序：前缀命中得分加倍，同分保持原顺序；可限制条数。 */
export function rankCompletions(
  query: string,
  candidates: readonly string[],
  options: RankOptions = {},
): readonly string[] {
  const limit = options.limit ?? candidates.length;
  if (options.preserveOrder === true) return candidates.slice(0, limit);
  const lowered = query.toLowerCase();
  return candidates
    .map((candidate, index) => {
      const base = fuzzyScore(query, candidate);
      const prefix = lowered.length > 0 && candidate.toLowerCase().startsWith(lowered);
      return { candidate, index, score: base < 0 ? base : prefix ? base * 2 : base };
    })
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

