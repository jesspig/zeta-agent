/**
 * 键名归一化、校验与展示格式化。
 *
 * 内部绑定可以使用键描述对象；用户配置使用字符串时，序列中的多个键以空白分隔，
 * 逗号分隔同一命令的多个替代序列（`a,,b` 等价于 `a` 与 `b`）。
 */
import type { KeySequencePart, KeyStrokeInput, NormalizedKeyStroke } from "./keymap-seam";

export type ModifierName = "ctrl" | "shift" | "meta" | "super" | "hyper";

/** 默认 leader 键与超时；配置与序列模块共用同一来源。 */
export const DEFAULT_LEADER_KEY = "ctrl+x";
export const DEFAULT_LEADER_TIMEOUT_MS = 2000;

const MODIFIER_ALIASES: Readonly<Record<string, ModifierName>> = {
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  shift: "shift",
  alt: "meta",
  meta: "meta",
  option: "meta",
  opt: "meta",
  super: "super",
  cmd: "super",
  command: "super",
  win: "super",
  hyper: "hyper",
};

const KEY_ALIASES: Readonly<Record<string, string>> = {
  enter: "return",
  esc: "escape",
  pgup: "pageup",
  pgdown: "pagedown",
  del: "delete",
  spacebar: "space",
  uparrow: "up",
  downarrow: "down",
  leftarrow: "left",
  rightarrow: "right",
};

const NAMED_KEYS = [
  "return", "enter", "escape", "esc", "tab", "space", "backspace", "delete", "del", "insert",
  "home", "end", "pageup", "pagedown", "up", "down", "left", "right",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
  "f13", "f14", "f15", "f16", "f17", "f18", "f19", "f20", "f21", "f22", "f23", "f24",
] as const;

const PUNCTUATION = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

export const KNOWN_NAMED_KEYS: ReadonlySet<string> = new Set(NAMED_KEYS);

export class KeymapKeyError extends Error {
  readonly code = "INVALID_BINDING" as const;
  constructor(readonly key: string, detail: string) {
    super(`INVALID_BINDING: ${detail}（键：${key}）`);
    this.name = "KeymapKeyError";
  }
}

export function normalizeModifierName(name: string): ModifierName | undefined {
  return MODIFIER_ALIASES[name.trim().toLowerCase()];
}

/** 单个键名归一化：别名、大小写与常见方向词。 */
export function normalizeKeyName(name: string): string {
  const lower = name.trim().toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
}

export function isKnownKeyName(name: string): boolean {
  const normalized = normalizeKeyName(name);
  if (normalized.length === 1) {
    if (/[a-z0-9]/.test(normalized)) return true;
    return PUNCTUATION.includes(normalized);
  }
  return KNOWN_NAMED_KEYS.has(normalized);
}

export interface ParsedChord {
  readonly modifiers: readonly ModifierName[];
  readonly key: string;
}

/** 解析一个和弦（如 `ctrl+shift+a`），未知键名报错并列出合法值。 */
export function parseChord(token: string): ParsedChord {
  const trimmed = token.trim();
  if (trimmed.length === 0) throw new KeymapKeyError(token, "空键名");
  const rawParts = trimmed.split("+");
  const modifiers: ModifierName[] = [];
  let key: string | undefined;
  for (const raw of rawParts) {
    const part = raw.trim();
    if (part.length === 0) throw new KeymapKeyError(token, "存在空片段");
    const modifier = normalizeModifierName(part);
    if (modifier !== undefined) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    if (key !== undefined) {
      throw new KeymapKeyError(token, "一次只能声明一个非修饰键，请用空白分隔序列中的多个键");
    }
    key = part;
  }
  if (key === undefined) throw new KeymapKeyError(token, "缺少按键名");
  const normalizedKey = normalizeKeyName(key);
  if (!isKnownKeyName(normalizedKey)) {
    throw new KeymapKeyError(
      token,
      `未知键名 "${key}"；合法键名包括 a-z、0-9、标点与 ${[...KNOWN_NAMED_KEYS].slice(0, 12).join("、")} 等`,
    );
  }
  return { modifiers, key: normalizedKey };
}

/**
 * 把可读序列（空白分隔多个键，支持 `leader` 前缀）归一成键位库可解析的形式。
 * 例：`leader+q` → `<leader>q`；`g g` → `gg`；`ctrl+x q` → `ctrl+xq`。
 */
export function normalizeSequenceString(sequence: string): string {
  const trimmed = sequence.trim();
  if (trimmed.length === 0) return "";
  const tokens = trimmed.split(/\s+/).filter((token) => token.length > 0);
  const normalizedTokens = tokens.map((token) => {
    const lower = token.toLowerCase();
    if (lower === "leader") return "<leader>";
    if (lower.startsWith("leader+")) return `<leader>${token.slice("leader+".length)}`;
    return token;
  });
  let result = "";
  for (const token of normalizedTokens) {
    if (token.startsWith("<leader>")) {
      result += `<leader>${token.slice("<leader>".length)}`;
      continue;
    }
    result += token;
  }
  return result;
}

/** 按逗号拆分替代序列，忽略空白与空片段。 */
export function splitBindingAlternatives(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

const MODIFIER_ORDER: readonly ModifierName[] = ["ctrl", "shift", "meta", "super", "hyper"];

const DISPLAY_KEY_NAMES: Readonly<Record<string, string>> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  pageup: "pgup",
  pagedown: "pgdn",
  delete: "del",
  return: "enter",
};

const DISPLAY_MODIFIERS: Readonly<Record<ModifierName, string>> = {
  ctrl: "ctrl",
  shift: "shift",
  meta: "alt",
  super: "super",
  hyper: "hyper",
};

export interface StrokeLike {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
  readonly super?: boolean;
  readonly hyper?: boolean;
}

/** 单个按键的展示文本：修饰键固定顺序，meta 显示为 alt，方向键用符号。 */
export function formatKeyStroke(stroke: StrokeLike): string {
  const parts: string[] = [];
  for (const modifier of MODIFIER_ORDER) {
    if (stroke[modifier] === true) parts.push(DISPLAY_MODIFIERS[modifier]);
  }
  const name = normalizeKeyName(stroke.name);
  parts.push(DISPLAY_KEY_NAMES[name] ?? name);
  return parts.join("+");
}

/** 多键序列的展示文本：逐键格式化后用空格连接。 */
export function formatKeyParts(parts: readonly KeySequencePart[]): string {
  return parts.map((part) => formatKeyStroke(part.stroke)).join(" ");
}

/** 键描述对象转成库使用的键输入。 */
export function toKeyStrokeInput(input: KeyStrokeInput): KeyStrokeInput {
  const modifiers: Partial<Record<ModifierName, boolean>> = {};
  for (const modifier of MODIFIER_ORDER) {
    if (input[modifier] === true) modifiers[modifier] = true;
  }
  return { name: normalizeKeyName(input.name), ...modifiers };
}

export function normalizeStroke(input: NormalizedKeyStroke): NormalizedKeyStroke {
  return {
    name: normalizeKeyName(input.name),
    ctrl: input.ctrl,
    shift: input.shift,
    meta: input.meta,
    super: input.super,
  };
}
