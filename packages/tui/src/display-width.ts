import { graphemes } from "./paste";

/**
 * 终端显示宽度：CJK/全角与 emoji 记 2 列，组合符/变体选择器记 0 列，
 * 其余记 1 列；按扩展字素簇聚合，避免把 emoji 组合或中文从中间切开。
 */
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const VS16 = 0xfe0f;
const ZWJ = 0x200d;
const KEYCAP = 0x20e3;
const EMOJI = /\p{Extended_Pictographic}/u;
const COMBINING = /\p{M}/u;

function isWide(cp: number): boolean {
  if (cp >= 0x1100 && cp <= 0x115f) return true;
  if (cp === 0x2329 || cp === 0x232a) return true;
  if (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) return true;
  if (cp >= 0xac00 && cp <= 0xd7a3) return true;
  if (cp >= 0xf900 && cp <= 0xfaff) return true;
  if (cp >= 0xfe10 && cp <= 0xfe19) return true;
  if (cp >= 0xfe30 && cp <= 0xfe6f) return true;
  if (cp >= 0xff00 && cp <= 0xff60) return true;
  if (cp >= 0xffe0 && cp <= 0xffe6) return true;
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return true;
  if (cp >= 0x1f300 && cp <= 0x1faff) return true;
  return cp >= 0x20000 && cp <= 0x3fffd;
}

export function graphemeDisplayWidth(segment: string): number {
  const points = [...segment].map((char) => char.codePointAt(0) ?? 0);
  if (
    points.includes(VS16) ||
    points.includes(ZWJ) ||
    points.includes(KEYCAP) ||
    points.some((cp) => EMOJI.test(String.fromCodePoint(cp)))
  ) {
    return 2;
  }
  let width = 0;
  for (const cp of points) {
    if (COMBINING.test(String.fromCodePoint(cp))) continue;
    if (isWide(cp)) return 2;
    width = 1;
  }
  return width;
}

export function displayWidth(text: string): number {
  let total = 0;
  for (const segment of SEGMENTER.segment(text)) total += graphemeDisplayWidth(segment.segment);
  return total;
}

/** 只取不超过 maxWidth 的前缀，不补省略号；用于逐 run 拼接。 */
export function takeWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  let used = 0;
  let out = "";
  for (const segment of SEGMENTER.segment(text)) {
    const width = graphemeDisplayWidth(segment.segment);
    if (used + width > maxWidth) break;
    out += segment.segment;
    used += width;
  }
  return out;
}

/** 按终端显示列截断；超宽时保留末尾省略号并把它计入总宽度。 */
export function truncateToWidth(text: string, maxWidth: number, ellipsis = "…"): string {
  if (displayWidth(text) <= maxWidth) return text;
  const mark = displayWidth(ellipsis) <= maxWidth ? ellipsis : "";
  return `${takeWidth(text, Math.max(0, maxWidth - displayWidth(mark)))}${mark}`;
}

/** 右侧定宽补齐，按显示列计算而非 UTF-16 长度。 */
export function padToWidth(text: string, width: number): string {
  const padding = Math.max(0, width - displayWidth(text));
  return `${text}${" ".repeat(padding)}`;
}

export interface StyledRunLike {
  readonly text: string;
}

/** 逐 run 截断到总显示宽度，保留原有样式与 run 边界；truncated 表示确实丢字。 */
export function truncateRuns<T extends StyledRunLike>(runs: readonly T[], maxWidth: number): {
  readonly runs: readonly T[];
  readonly truncated: boolean;
} {
  let remaining = Math.max(0, maxWidth);
  const kept: T[] = [];
  let truncated = false;
  for (const run of runs) {
    if (remaining <= 0) {
      truncated = true;
      continue;
    }
    const taken = takeWidth(run.text, remaining);
    if (taken.length !== run.text.length) truncated = true;
    kept.push({ ...run, text: taken });
    remaining -= displayWidth(taken);
  }
  return { runs: kept, truncated };
}

/** 多行文本逐行按显示宽度截断，不改变行数。 */
export function truncateLines(text: string, maxWidth: number, ellipsis = "…"): string {
  return text
    .split("\n")
    .map((line) => truncateToWidth(line, maxWidth, ellipsis))
    .join("\n");
}

export { graphemes };
