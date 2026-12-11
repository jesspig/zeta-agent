/**
 * 输入区的运行控制语义：提交与换行判定、排队限制、中断二次确认、leader 序列、
 * 清空归档规则与退出词。全部为可注入时钟的纯状态机，界面只读状态。
 */
import { formatPromptKey, normalizePromptKey, type PromptKeyEvent } from "./editor-keys";

type SubmitIntent = "submit" | "queue" | "newline" | null;

/**
 * 回车语义：普通回车提交；alt/meta 回车排队（既有契约）；
 * shift/ctrl 回车与 ctrl+j 换行。其他按键返回 null。
 */
export function resolveSubmitIntent(event: PromptKeyEvent): SubmitIntent {
  const key = normalizePromptKey(event);
  if (key === null) return null;
  if (key.ctrl && key.name === "j") return "newline";
  if (key.name !== "return") return null;
  if (key.shift || key.ctrl) return "newline";
  if (key.alt) return "queue";
  return "submit";
}

export function isExitWord(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "exit" || trimmed === "quit" || trimmed === ":q";
}

interface QueueDecision {
  readonly ok: boolean;
  readonly reason?: "empty" | "shell" | "exit-word" | "slash-arguments" | "editor-context";
}

export const QUEUE_WARNING = "此提示无法排队";
export const EDITOR_CONTEXT_QUEUE_WARNING = "编辑器上下文无法排队";

/** 排队限制：shell 模式、退出词、带参数的斜杠命令与待发编辑器上下文被拒绝。 */
export function canQueuePrompt(
  text: string,
  options: { readonly shell?: boolean; readonly editorContext?: boolean } = {},
): QueueDecision {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  if (options.editorContext === true) return { ok: false, reason: "editor-context" };
  if (options.shell === true) return { ok: false, reason: "shell" };
  if (isExitWord(trimmed)) return { ok: false, reason: "exit-word" };
  if (trimmed.startsWith("/") && /\s/.test(trimmed)) return { ok: false, reason: "slash-arguments" };
  return { ok: true };
}

export interface InterruptController {
  /** 按一次 Esc：第一次进入确认态，窗口内第二次返回 interrupted。 */
  press(): "armed" | "interrupted" | "idle";
  isArmed(): boolean;
  disarm(): void;
  /** 距离窗口结束的剩余毫秒；未进入确认态时为 0。 */
  remaining(): number;
}

const INTERRUPT_WINDOW_MS = 5000;

/** 中断二次确认：armed 状态只在窗口内有效，超时自动复位。 */
export function createInterruptController(options: {
  readonly windowMs?: number;
  readonly now?: () => number;
} = {}): InterruptController {
  const windowMs = options.windowMs ?? INTERRUPT_WINDOW_MS;
  const now = options.now ?? Date.now;
  let armedAt: number | null = null;
  const fresh = (): boolean => armedAt !== null && now() - armedAt <= windowMs;
  return {
    press() {
      if (fresh()) {
        armedAt = null;
        return "interrupted";
      }
      armedAt = now();
      return "armed";
    },
    isArmed() {
      return fresh();
    },
    disarm() {
      armedAt = null;
    },
    remaining() {
      if (!fresh()) return 0;
      return Math.max(0, windowMs - (now() - armedAt!));
    },
  };
}

interface LeaderCommand {
  readonly name: string;
  readonly key: PromptKeyEvent;
}

type LeaderFeed =
  | { readonly kind: "none" }
  | { readonly kind: "pending" }
  | { readonly kind: "command"; readonly command: string }
  | { readonly kind: "consumed" };

export interface PromptLeader {
  feed(event: PromptKeyEvent): LeaderFeed;
  isPending(): boolean;
  clear(): void;
}

/** leader 前缀序列：pending 超时后按键按全新输入处理；未命中整个序列被消费。 */
export function createPromptLeader(options: {
  readonly leader?: PromptKeyEvent;
  readonly commands: readonly LeaderCommand[];
  readonly timeoutMs?: number;
  readonly now?: () => number;
}): PromptLeader {
  const leader = options.leader ?? { name: "x", ctrl: true };
  const timeoutMs = options.timeoutMs ?? 2000;
  const now = options.now ?? Date.now;
  const leaderChord = formatPromptKey(normalizePromptKey(leader)!);
  let pendingAt: number | null = null;
  const isPending = (): boolean =>
    pendingAt !== null && now() - pendingAt <= timeoutMs;
  return {
    feed(event) {
      const key = normalizePromptKey(event);
      if (key === null) return { kind: "none" };
      const chord = formatPromptKey(key);
      if (isPending()) {
        pendingAt = null;
        const command = options.commands.find((entry) => formatPromptKey(normalizePromptKey(entry.key)!) === chord);
        return command === undefined ? { kind: "consumed" } : { kind: "command", command: command.name };
      }
      if (chord === leaderChord) {
        pendingAt = now();
        return { kind: "pending" };
      }
      return { kind: "none" };
    },
    isPending,
    clear() {
      pendingAt = null;
    },
  };
}

/** 清空时是否把草稿记入历史：20 字符以上，或含粘贴/文件/代理等芯片。 */
export function shouldArchiveDraft(text: string, attachmentCount = 0): boolean {
  if (text.length >= 20) return true;
  if (attachmentCount > 0) return true;
  return /\[(?:paste #\d+|图片|文件|代理|技能)/.test(text);
}