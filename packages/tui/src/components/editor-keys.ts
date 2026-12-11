/**
 * 托管输入层的编辑键表。
 *
 * - 表是唯一来源：命中表中的按键由本层执行并消费，原生 textarea 不再处理；
 * - 修饰键归一：alt 与 meta/option 同义，super 在 macOS 为 Command；
 * - 未命中的按键继续交给控件自身。
 */
export type PromptEditAction =
  | "move-left" | "move-right" | "move-up" | "move-down"
  | "select-left" | "select-right" | "select-up" | "select-down"
  | "line-home" | "line-end"
  | "select-line-home" | "select-line-end"
  | "visual-line-home" | "visual-line-end"
  | "select-visual-line-home" | "select-visual-line-end"
  | "buffer-home" | "buffer-end"
  | "select-buffer-home" | "select-buffer-end"
  | "delete-line" | "delete-to-line-end" | "delete-to-line-start"
  | "backspace" | "delete"
  | "undo" | "redo"
  | "word-forward" | "word-backward"
  | "select-word-forward" | "select-word-backward"
  | "delete-word-forward" | "delete-word-backward"
  | "select-all";

export interface PromptKeyEvent {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
  readonly option?: boolean;
  readonly super?: boolean;
  readonly hyper?: boolean;
  readonly eventType?: string;
  readonly isComposing?: boolean;
}

interface NormalizedPromptKey {
  readonly name: string;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly super: boolean;
  readonly hyper: boolean;
}

const KEY_ALIASES: Readonly<Record<string, string>> = {
  enter: "return",
  esc: "escape",
  del: "delete",
  spacebar: "space",
  uparrow: "up",
  downarrow: "down",
  leftarrow: "left",
  rightarrow: "right",
};

/** 归一化按键：释放事件与 IME 组合不进入托管层，大写字母折叠为 shift+小写。 */
export function normalizePromptKey(event: PromptKeyEvent): NormalizedPromptKey | null {
  if (event.eventType === "release" || event.isComposing === true) return null;
  const raw = event.name.trim();
  let shift = event.shift === true;
  if (raw.length === 1 && raw >= "A" && raw <= "Z") shift = true;
  let name = raw.toLowerCase();
  name = KEY_ALIASES[name] ?? name;
  return {
    name,
    ctrl: event.ctrl === true,
    shift,
    alt: event.meta === true || event.option === true,
    super: event.super === true,
    hyper: event.hyper === true,
  };
}

const MODIFIER_ORDER = ["ctrl", "shift", "alt", "super", "hyper"] as const;

/** 展示与匹配共用的和弦文本：修饰键固定顺序，meta 显示为 alt。 */
export function formatPromptKey(key: NormalizedPromptKey): string {
  const parts: string[] = [];
  for (const modifier of MODIFIER_ORDER) {
    if (key[modifier]) parts.push(modifier);
  }
  parts.push(key.name);
  return parts.join("+");
}

interface PromptEditBinding {
  readonly action: PromptEditAction;
  readonly keys: readonly PromptKeyEvent[];
}

function stroke(name: string, modifiers: Omit<PromptKeyEvent, "name"> = {}): PromptKeyEvent {
  return { name, ...modifiers };
}

function binding(action: PromptEditAction, keys: readonly PromptKeyEvent[]): PromptEditBinding {
  return { action, keys };
}

const PROMPT_EDIT_BINDINGS: readonly PromptEditBinding[] = Object.freeze([
  binding("move-left", [stroke("left"), stroke("b", { ctrl: true })]),
  binding("move-right", [stroke("right"), stroke("f", { ctrl: true })]),
  binding("move-up", [stroke("up")]),
  binding("move-down", [stroke("down")]),
  binding("select-left", [stroke("left", { shift: true })]),
  binding("select-right", [stroke("right", { shift: true })]),
  binding("select-up", [stroke("up", { shift: true })]),
  binding("select-down", [stroke("down", { shift: true })]),
  binding("line-home", [stroke("a", { ctrl: true })]),
  binding("line-end", [stroke("e", { ctrl: true })]),
  binding("select-line-home", [stroke("a", { ctrl: true, shift: true })]),
  binding("select-line-end", [stroke("e", { ctrl: true, shift: true })]),
  binding("visual-line-home", [stroke("a", { meta: true })]),
  binding("visual-line-end", [stroke("e", { meta: true })]),
  binding("select-visual-line-home", [stroke("a", { meta: true, shift: true })]),
  binding("select-visual-line-end", [stroke("e", { meta: true, shift: true })]),
  binding("select-buffer-home", [stroke("home", { shift: true })]),
  binding("select-buffer-end", [stroke("end", { shift: true })]),
  binding("delete-line", [stroke("d", { ctrl: true, shift: true })]),
  binding("delete-to-line-end", [stroke("k", { ctrl: true })]),
  binding("delete-to-line-start", [stroke("u", { ctrl: true })]),
  binding("backspace", [stroke("backspace"), stroke("backspace", { shift: true })]),
  binding("delete", [stroke("d", { ctrl: true }), stroke("delete"), stroke("delete", { shift: true })]),
  binding("undo", [stroke("-", { ctrl: true }), stroke("z", { super: true }), stroke("z", { ctrl: true })]),
  binding("redo", [stroke(".", { ctrl: true }), stroke("z", { super: true, shift: true })]),
  binding("word-forward", [stroke("f", { meta: true }), stroke("right", { meta: true }), stroke("right", { ctrl: true })]),
  binding("word-backward", [stroke("b", { meta: true }), stroke("left", { meta: true }), stroke("left", { ctrl: true })]),
  binding("select-word-forward", [stroke("f", { meta: true, shift: true }), stroke("right", { meta: true, shift: true })]),
  binding("select-word-backward", [stroke("b", { meta: true, shift: true }), stroke("left", { meta: true, shift: true })]),
  binding("delete-word-forward", [stroke("d", { meta: true }), stroke("delete", { meta: true }), stroke("delete", { ctrl: true })]),
  binding("delete-word-backward", [stroke("w", { ctrl: true }), stroke("backspace", { ctrl: true }), stroke("backspace", { meta: true })]),
  binding("select-all", [stroke("a", { super: true })]),
]);

function buildBindingIndex(): ReadonlyMap<string, PromptEditAction> {
  const index = new Map<string, PromptEditAction>();
  for (const entry of PROMPT_EDIT_BINDINGS) {
    for (const key of entry.keys) {
      const normalized = normalizePromptKey(key);
      if (normalized !== null) index.set(formatPromptKey(normalized), entry.action);
    }
  }
  return index;
}

const BINDING_BY_CHORD: ReadonlyMap<string, PromptEditAction> = buildBindingIndex();

/** 查表：返回该按键应执行的编辑动作；无命中返回 null。 */
export function resolvePromptEditAction(event: PromptKeyEvent): PromptEditAction | null {
  const key = normalizePromptKey(event);
  if (key === null) return null;
  return BINDING_BY_CHORD.get(formatPromptKey(key)) ?? null;
}

/** 托管编辑器的最小能力视图；真实 textarea 全部具备，测试可只提供子集。 */
interface ManagedTextArea {
  moveCursorLeft?(options?: { select?: boolean }): boolean;
  moveCursorRight?(options?: { select?: boolean }): boolean;
  moveCursorUp?(options?: { select?: boolean }): boolean;
  moveCursorDown?(options?: { select?: boolean }): boolean;
  gotoLineHome?(options?: { select?: boolean }): boolean;
  gotoLineEnd?(options?: { select?: boolean }): boolean;
  gotoVisualLineHome?(options?: { select?: boolean }): boolean;
  gotoVisualLineEnd?(options?: { select?: boolean }): boolean;
  gotoBufferHome?(options?: { select?: boolean }): boolean;
  gotoBufferEnd?(options?: { select?: boolean }): boolean | void;
  deleteLine?(): boolean;
  deleteToLineEnd?(): boolean;
  deleteToLineStart?(): boolean;
  deleteCharBackward?(): boolean;
  deleteChar?(): boolean;
  undo?(): boolean;
  redo?(): boolean;
  moveWordForward?(options?: { select?: boolean }): boolean;
  moveWordBackward?(options?: { select?: boolean }): boolean;
  deleteWordForward?(): boolean;
  deleteWordBackward?(): boolean;
  selectAll?(): boolean;
}

/** 执行编辑动作；控件缺少该能力时返回 false，由调用方决定是否消费。 */
export function runPromptEditAction(area: ManagedTextArea, action: PromptEditAction): boolean {
  const select = { select: true };
  switch (action) {
    case "move-left": return area.moveCursorLeft?.() === true;
    case "move-right": return area.moveCursorRight?.() === true;
    case "move-up": return area.moveCursorUp?.() === true;
    case "move-down": return area.moveCursorDown?.() === true;
    case "select-left": return area.moveCursorLeft?.(select) === true;
    case "select-right": return area.moveCursorRight?.(select) === true;
    case "select-up": return area.moveCursorUp?.(select) === true;
    case "select-down": return area.moveCursorDown?.(select) === true;
    case "line-home": return area.gotoLineHome?.() === true;
    case "line-end": return area.gotoLineEnd?.() === true;
    case "select-line-home": return area.gotoLineHome?.(select) === true;
    case "select-line-end": return area.gotoLineEnd?.(select) === true;
    case "visual-line-home": return area.gotoVisualLineHome?.() === true;
    case "visual-line-end": return area.gotoVisualLineEnd?.() === true;
    case "select-visual-line-home": return area.gotoVisualLineHome?.(select) === true;
    case "select-visual-line-end": return area.gotoVisualLineEnd?.(select) === true;
    case "buffer-home": return area.gotoBufferHome?.() === true;
    case "buffer-end": return area.gotoBufferEnd?.() === true;
    case "select-buffer-home": return area.gotoBufferHome?.(select) === true;
    case "select-buffer-end": return area.gotoBufferEnd?.(select) === true;
    case "delete-line": return area.deleteLine?.() === true;
    case "delete-to-line-end": return area.deleteToLineEnd?.() === true;
    case "delete-to-line-start": return area.deleteToLineStart?.() === true;
    case "backspace": return area.deleteCharBackward?.() === true;
    case "delete": return area.deleteChar?.() === true;
    case "undo": return area.undo?.() === true;
    case "redo": return area.redo?.() === true;
    case "word-forward": return area.moveWordForward?.() === true;
    case "word-backward": return area.moveWordBackward?.() === true;
    case "select-word-forward": return area.moveWordForward?.(select) === true;
    case "select-word-backward": return area.moveWordBackward?.(select) === true;
    case "delete-word-forward": return area.deleteWordForward?.() === true;
    case "delete-word-backward": return area.deleteWordBackward?.() === true;
    case "select-all": return area.selectAll?.() === true;
  }
}
