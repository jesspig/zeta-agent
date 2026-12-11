const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function graphemes(text: string): string[] {
  return [...GRAPHEME_SEGMENTER.segment(text)].map((segment) => segment.segment);
}

export function graphemeSafeTruncate(text: string, maxGraphemes: number): string {
  const parts = graphemes(text);
  return parts.slice(0, Math.max(0, maxGraphemes)).join("");
}

interface KillRing {
  kill(text: string): void;
  yank(): string | null;
  yankPop(): string | null;
}

export function killRing(): KillRing {
  const entries: string[] = [];
  let index = -1;
  let lastYank = false;

  return {
    kill(text) {
      if (text.length === 0) return;
      entries.push(text);
      index = entries.length - 1;
      lastYank = false;
    },
    yank() {
      if (entries.length === 0) return null;
      index = entries.length - 1;
      lastYank = true;
      return entries[index] ?? null;
    },
    yankPop() {
      if (entries.length === 0) return null;
      if (!lastYank) return this.yank();
      if (index > 0) index -= 1;
      return entries[index] ?? null;
    },
  };
}

interface UndoStack {
  record(value: string): void;
  undo(): string | null;
  redo(): string | null;
}

export function undoStack(): UndoStack {
  const states: string[] = [];
  let cursor = -1;

  return {
    record(value) {
      if (states[cursor] === value) return;
      states.splice(cursor + 1);
      states.push(value);
      cursor = states.length - 1;
    },
    undo() {
      if (cursor <= 0) return null;
      cursor -= 1;
      return states[cursor] ?? null;
    },
    redo() {
      if (cursor >= states.length - 1) return null;
      cursor += 1;
      return states[cursor] ?? null;
    },
  };
}

export function formatPasteBlock(id: number, extraLines: number): string {
  return `[paste #${id} +${extraLines} lines]`;
}

export function foldLargePaste(text: string, id: number): string {
  const lines = text.split("\n");
  if (lines.length <= 10) return text;
  return formatPasteBlock(id, lines.length - 10);
}

interface FoldedPaste {
  readonly text: string;
  readonly blocks: readonly { readonly id: number; readonly content: string }[];
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export function foldBracketedPaste(input: string): FoldedPaste {
  const blocks: { id: number; content: string }[] = [];
  let text = input;
  let id = 0;
  let start = text.indexOf(PASTE_START);
  while (start !== -1) {
    const end = text.indexOf(PASTE_END, start + PASTE_START.length);
    if (end === -1) break;
    const content = text.slice(start + PASTE_START.length, end);
    id += 1;
    blocks.push({ id, content });
    text = text.slice(0, start) + `[paste #${id}]` + text.slice(end + PASTE_END.length);
    start = text.indexOf(PASTE_START, start + `[paste #${id}]`.length);
  }
  return { text, blocks };
}

/** 统一步骤：CRLF 与 CR 都归一为 LF；保留制表符与其余字符。 */
function normalizePastedText(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

interface PasteBlock {
  readonly id: number;
  readonly content: string;
  readonly lines: number;
}

interface PasteInsertResult {
  readonly kind: "text" | "placeholder" | "expanded";
  readonly text: string;
  readonly blockId?: number;
}

interface PasteRegistryOptions {
  /** 达到该行数即折叠。 */
  readonly foldLines?: number;
  /** 超过该字符数即折叠。 */
  readonly foldChars?: number;
  /** 完整粘贴：永不折叠。 */
  readonly fullPaste?: () => boolean;
}

interface PasteRegistry {
  insert(raw: string, currentText?: string): PasteInsertResult;
  expand(id: number): string | null;
  expandPlaceholders(text: string): string;
  blocks(): readonly PasteBlock[];
  isPlaceholder(text: string): boolean;
}

const PASTE_FOLD_LINES = 3;
const PASTE_FOLD_CHARS = 150;

/** 大文本折叠与展开：同一内容紧邻占位再次粘贴时改为展开原文。 */
export function createPasteRegistry(options: PasteRegistryOptions = {}): PasteRegistry {
  const foldLines = options.foldLines ?? PASTE_FOLD_LINES;
  const foldChars = options.foldChars ?? PASTE_FOLD_CHARS;
  const fullPaste = options.fullPaste ?? (() => false);
  const blocks = new Map<number, PasteBlock>();
  let nextId = 1;
  const placeholderPattern = /\[paste #(\d+)(?: [^\]]*)?\]/g;
  return {
    insert(raw, currentText = "") {
      const text = normalizePastedText(raw);
      const lines = text.split("\n").length;
      const shouldFold = !fullPaste() && (lines >= foldLines || text.length > foldChars);
      if (!shouldFold) return { kind: "text", text };
      const previous = [...blocks.values()].at(-1);
      const lastBlock = previous === undefined ? undefined : blocks.get(previous.id);
      if (lastBlock !== undefined && lastBlock.content === text && currentText.endsWith(`[paste #${lastBlock.id}]`)) {
        blocks.delete(lastBlock.id);
        return { kind: "expanded", text, blockId: lastBlock.id };
      }
      const id = nextId++;
      blocks.set(id, { id, content: text, lines });
      return { kind: "placeholder", text: `[paste #${id}]`, blockId: id };
    },
    expand(id) {
      return blocks.get(id)?.content ?? null;
    },
    expandPlaceholders(text) {
      return text.replace(placeholderPattern, (whole, digits: string) => blocks.get(Number(digits))?.content ?? whole);
    },
    blocks() {
      return [...blocks.values()].map((block) => ({ ...block }));
    },
    isPlaceholder(text) {
      return /^\[paste #\d+\]$/.test(text);
    },
  };
}

/** 串行队列：前一个异步任务完成后才启动下一个，保证粘贴不交错丢字。 */
export function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

