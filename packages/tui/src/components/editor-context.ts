/**
 * 外部编辑器选区上下文：footer 显示文件名与行号范围，待发时由界面加强调色。
 * 移除后要等选区真正变化才会再次出现。
 */
import { graphemeSafeTruncate } from "../paste";

export interface EditorSelectionContext {
  readonly file: string;
  readonly startLine: number;
  readonly endLine?: number;
  readonly segments?: number;
}

export interface EditorContextStore {
  set(context: EditorSelectionContext): void;
  clear(): void;
  current(): EditorSelectionContext | null;
  /** 移除后同一选区不再出现；选区变化（文件或行号不同）时重新出现。 */
  accept(next: EditorSelectionContext | null): EditorSelectionContext | null;
}

function selectionKey(context: EditorSelectionContext | null): string {
  if (context === null) return "";
  return `${context.file}:${context.startLine}-${context.endLine ?? context.startLine}:${context.segments ?? 1}`;
}

export function createEditorContextStore(): EditorContextStore {
  let current: EditorSelectionContext | null = null;
  let suppressedKey: string | null = null;
  const apply = (next: EditorSelectionContext | null): EditorSelectionContext | null => {
    current = next;
    if (next !== null && selectionKey(next) !== suppressedKey) suppressedKey = null;
    if (next !== null && selectionKey(next) === suppressedKey) return null;
    return next;
  };
  return {
    set(context) {
      current = context;
    },
    clear() {
      suppressedKey = selectionKey(current);
      current = null;
    },
    current() {
      return current;
    },
    accept(next) {
      return apply(next);
    },
  };
}

/** 单行显示一个行号；跨行显示范围；多段追加 +N；无选区时显示文件或空。 */
export function formatSelectionContext(
  context: EditorSelectionContext | null,
  maxWidth = 40,
): string {
  if (context === null) return "";
  const end = context.endLine;
  const range =
    end === undefined || end <= context.startLine
      ? String(context.startLine)
      : `${context.startLine}-${end}`;
  const extra = context.segments !== undefined && context.segments > 1 ? ` +${context.segments - 1}` : "";
  return graphemeSafeTruncate(`${context.file}:${range}${extra}`, maxWidth);
}
