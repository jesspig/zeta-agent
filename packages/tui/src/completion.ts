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

