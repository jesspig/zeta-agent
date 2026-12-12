/**
 * 列表模型：选项、动作、加权模糊搜索、光标移动、分区与分组行。
 *
 * 纯函数模块，供列表对话框与测试直接使用。
 */
import { fuzzyScore } from "../../completion";

export interface ListOption {
  readonly value: string;
  readonly title: string;
  readonly description?: string;
  readonly category?: string;
  readonly searchText?: string;
  readonly detail?: string;
  /** 行右侧的值。 */
  readonly footer?: string;
  readonly disabled?: boolean;
  readonly color?: string;
}

export interface ListAction {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly group?: "secondary" | "primary";
  readonly disabled?: boolean;
  readonly hidden?: boolean;
  readonly run: (option: ListOption | undefined) => void;
}

const TITLE_WEIGHT = 3;
const CATEGORY_WEIGHT = 2;
const EXTRA_WEIGHT = 1;
const DEFAULT_PAGE = 10;

/** 加权模糊分数：标题 > 分类 > 补充文本/值；不匹配返回 -1。 */
export function optionScore(query: string, option: ListOption): number {
  if (query.length === 0) return 0;
  let score = -1;
  const title = fuzzyScore(query, option.title);
  if (title >= 0) score = Math.max(score, title * TITLE_WEIGHT + 2);
  if (option.category !== undefined) {
    const category = fuzzyScore(query, option.category);
    if (category >= 0) score = Math.max(score, category * CATEGORY_WEIGHT);
  }
  if (option.searchText !== undefined) {
    const extra = fuzzyScore(query, option.searchText);
    if (extra >= 0) score = Math.max(score, extra * EXTRA_WEIGHT);
  }
  const value = fuzzyScore(query, option.value);
  if (value >= 0) score = Math.max(score, value);
  return score;
}

/** 过滤并排序；查询为空时保留原顺序，非空时排除禁用项。 */
export function filterListOptions(query: string, options: readonly ListOption[]): readonly ListOption[] {
  if (query.length === 0) return options;
  const scored: { option: ListOption; score: number; order: number }[] = [];
  options.forEach((option, order) => {
    if (option.disabled === true) return;
    const score = optionScore(query, option);
    if (score >= 0) scored.push({ option, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((entry) => entry.option);
}

export function moveCursor(current: number, delta: number, length: number, wrap = true): number {
  if (length === 0) return 0;
  const raw = current + delta;
  if (!wrap) return Math.min(Math.max(0, raw), length - 1);
  return ((raw % length) + length) % length;
}

export function pageCursor(current: number, direction: 1 | -1, length: number, page = DEFAULT_PAGE): number {
  return moveCursor(current, direction * page, length);
}

/** 跳到上/下一个分区首项并环绕；只有分区导航启用时由调用方使用。 */
export function sectionCursor(
  options: readonly ListOption[],
  current: number,
  direction: 1 | -1,
): number {
  if (options.length === 0) return 0;
  const categories = [...new Set(options.map((option) => option.category ?? ""))];
  if (categories.length <= 1) return current;
  const currentCategory = options[current]?.category ?? "";
  const index = categories.indexOf(currentCategory);
  const next = (index + direction + categories.length) % categories.length;
  const target = categories[next];
  const found = options.findIndex((option) => (option.category ?? "") === target);
  return found >= 0 ? found : current;
}

export type ListRow =
  | { readonly kind: "group"; readonly category: string; readonly rowKey: string }
  | { readonly kind: "option"; readonly option: ListOption; readonly index: number; readonly rowKey: string };

export function buildListRows(
  options: readonly ListOption[],
  searching: boolean,
  grouped: boolean,
  suggested: readonly string[] = [],
): readonly ListRow[] {
  const rows: ListRow[] = [];
  const suggestSet = new Set(suggested);
  if (!searching && grouped && suggestSet.size > 0) {
    rows.push({ kind: "group", category: "建议", rowKey: "group:__suggested__" });
    options.forEach((option, index) => {
      if (!suggestSet.has(option.value)) return;
      rows.push({ kind: "option", option, index, rowKey: `suggested:${option.value}:${index}` });
    });
  }
  let lastCategory: string | undefined;
  options.forEach((option, index) => {
    if (!searching && grouped && option.category !== undefined && option.category !== lastCategory) {
      rows.push({ kind: "group", category: option.category, rowKey: `group:${option.category}:${index}` });
      lastCategory = option.category;
    }
    rows.push({ kind: "option", option, index, rowKey: `option:${option.value}:${index}` });
  });
  return rows;
}
