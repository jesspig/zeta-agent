/**
 * 短暂提示（toast）：同一时刻只显示一条，其余入队。
 *
 * 语义要点：
 * - 默认停留 5000ms，调用方可指定；
 * - 已有当前提示且（被暂停或队列非空）时追加，否则替换并重新计时；
 * - 悬停暂停并保留剩余时间，离开后按剩余时间继续；
 * - 点击先关闭当前提示，再执行其动作；
 * - 可携带来源会话信息，但点击只执行动作，不跳转会话。
 */
import { TIMING, systemClock, type Clock, type TimerHandle } from "./timing";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastAction {
  readonly name: string;
  run(): void;
}

export interface ToastSessionSource {
  readonly id: string;
  readonly title?: string;
}

export interface ToastInput {
  readonly message: string;
  readonly kind?: ToastKind;
  readonly title?: string;
  readonly durationMs?: number;
  readonly action?: ToastAction;
  readonly sourceSession?: ToastSessionSource;
}

export interface ToastEntry {
  readonly id: number;
  readonly kind: ToastKind;
  readonly message: string;
  readonly title?: string;
  readonly durationMs: number;
  readonly action?: ToastAction;
  readonly sourceSession?: ToastSessionSource;
}

export interface ToastSnapshot {
  readonly current?: ToastEntry;
  readonly queue: readonly ToastEntry[];
  readonly paused: boolean;
  readonly remainingMs: number;
}

export interface ToastController {
  snapshot(): ToastSnapshot;
  push(input: ToastInput): ToastEntry;
  /** 鼠标进入暂停计时并保留剩余时间；离开按剩余时间继续。 */
  hover(entering: boolean): void;
  /** 关闭当前提示，队列下一条开始计时。 */
  dismiss(): void;
  /** 关闭当前提示后执行其动作。 */
  click(): void;
  dispose(): void;
  subscribe(listener: () => void): () => void;
}

export interface ToastControllerOptions {
  readonly clock?: Clock;
  readonly defaultDurationMs?: number;
}

/** 提示最大宽度：60 列与终端宽度减 6 的较小者。 */
export function toastMaxWidth(terminalWidth: number): number {
  return Math.max(1, Math.min(60, Math.floor(terminalWidth) - 6));
}

/** 错误对象转提示：显示可读消息，类型为错误。 */
export function toastFromError(error: unknown, options: Omit<ToastInput, "message" | "kind"> = {}): ToastInput {
  const objectMessage =
    typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : typeof error === "string" && error.length > 0
        ? error
        : objectMessage.length > 0
          ? objectMessage
          : "发生未知错误";
  return { ...options, kind: "error", message };
}

export function createToastController(options: ToastControllerOptions = {}): ToastController {
  const clock = options.clock ?? systemClock();
  const defaultDuration = options.defaultDurationMs ?? TIMING.toastDefaultMs;
  let current: ToastEntry | undefined;
  let queue: ToastEntry[] = [];
  let paused = false;
  let remainingMs = 0;
  let expiresAt: number | undefined;
  let timer: TimerHandle | undefined;
  let nextId = 1;
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const clearTimer = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };

  const schedule = (durationMs: number): void => {
    clearTimer();
    remainingMs = Math.max(0, durationMs);
    expiresAt = clock.now() + remainingMs;
    timer = clock.setTimeout(() => {
      timer = undefined;
      expiresAt = undefined;
      advance();
    }, remainingMs);
  };

  const advance = (): void => {
    current = queue.shift();
    queue = [...queue];
    if (current === undefined) {
      paused = false;
      remainingMs = 0;
      emit();
      return;
    }
    paused = false;
    schedule(current.durationMs);
    emit();
  };

  const toEntry = (input: ToastInput): ToastEntry => ({
    id: nextId++,
    kind: input.kind ?? "info",
    message: input.message,
    durationMs: Math.max(0, input.durationMs ?? defaultDuration),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.action !== undefined ? { action: input.action } : {}),
    ...(input.sourceSession !== undefined ? { sourceSession: input.sourceSession } : {}),
  });

  const controller: ToastController = {
    snapshot: () => ({
      ...(current !== undefined ? { current } : {}),
      queue: [...queue],
      paused,
      remainingMs: expiresAt !== undefined ? Math.max(0, expiresAt - clock.now()) : remainingMs,
    }),
    push(input) {
      const entry = toEntry(input);
      if (current === undefined) {
        current = entry;
        schedule(entry.durationMs);
      } else if (paused || queue.length > 0) {
        queue = [...queue, entry];
      } else {
        current = entry;
        schedule(entry.durationMs);
      }
      emit();
      return entry;
    },
    hover(entering) {
      if (current === undefined || entering === paused) return;
      if (entering) {
        remainingMs = expiresAt === undefined ? remainingMs : Math.max(0, expiresAt - clock.now());
        clearTimer();
        expiresAt = undefined;
        paused = true;
      } else {
        paused = false;
        schedule(remainingMs);
      }
      emit();
    },
    dismiss() {
      clearTimer();
      expiresAt = undefined;
      advance();
    },
    click() {
      const action = current?.action;
      controller.dismiss();
      action?.run();
    },
    dispose() {
      clearTimer();
      current = undefined;
      queue = [];
      paused = false;
      remainingMs = 0;
      listeners.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return controller;
}
