/**
 * 二次确认：第一次按键进入待确认，第二次按键对同一条目生效。
 *
 * - 中断运行中的会话、行内前端退出：5000ms 后自动清除，再次按键重新计时；
 * - 删除会话/暂存项/集成账户/工作树：未观察到自动过期，移动选中项或关闭对话框即清除。
 * 二次确认只对同一条目有效；选中项改变后必须重新按两次。
 */
import { TIMING, systemClock, type Clock, type TimerHandle } from "./timing";

export type ConfirmPressResult = "armed" | "confirmed" | "expired";

export interface ConfirmState {
  readonly armed: boolean;
  readonly itemId?: string;
  readonly remainingMs?: number;
}

export interface ConfirmGateOptions {
  /** 超时毫秒；null 表示不自动过期（删除确认）。 */
  readonly timeoutMs?: number | null;
  readonly clock?: Clock;
  readonly onChange?: (state: ConfirmState) => void;
}

export interface ConfirmGate {
  /** 返回 armed（已进入待确认）、confirmed（第二次按下）或 expired（上次已超时后重新进入待确认）。 */
  press(itemId?: string): ConfirmPressResult;
  state(): ConfirmState;
  /** 选中项改变或对话框关闭时清除确认态。 */
  reset(): void;
  dispose(): void;
}

export function createConfirmGate(options: ConfirmGateOptions = {}): ConfirmGate {
  const clock = options.clock ?? systemClock();
  const timeoutMs = options.timeoutMs === null ? undefined : (options.timeoutMs ?? TIMING.interruptConfirmMs);
  let armedItem: string | undefined;
  let armed = false;
  let expiresAt: number | undefined;
  let timer: TimerHandle | undefined;
  let lastExpired = false;

  const clearTimer = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };

  const snapshot = (): ConfirmState => ({
    armed,
    ...(armedItem !== undefined ? { itemId: armedItem } : {}),
    ...(armed && expiresAt !== undefined ? { remainingMs: Math.max(0, expiresAt - clock.now()) } : {}),
  });

  const emit = (): void => options.onChange?.(snapshot());

  const disarm = (): void => {
    clearTimer();
    armed = false;
    armedItem = undefined;
    expiresAt = undefined;
  };

  const arm = (itemId: string | undefined): void => {
    clearTimer();
    armed = true;
    armedItem = itemId;
    lastExpired = false;
    if (timeoutMs !== undefined) {
      expiresAt = clock.now() + timeoutMs;
      timer = clock.setTimeout(() => {
        timer = undefined;
        disarm();
        lastExpired = true;
        emit();
      }, timeoutMs);
    }
    emit();
  };

  return {
    press(itemId) {
      const expiredBefore = lastExpired;
      lastExpired = false;
      if (armed && armedItem === itemId) {
        disarm();
        emit();
        return "confirmed";
      }
      arm(itemId);
      return expiredBefore ? "expired" : "armed";
    },
    state: snapshot,
    reset() {
      disarm();
      lastExpired = false;
      emit();
    },
    dispose() {
      clearTimer();
    },
  };
}
