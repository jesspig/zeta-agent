/**
 * 动画与加载指示：旋转指示器、微光步进、可见性累计与中断闪烁。
 *
 * 动画默认开启，可按实例关闭；关闭时指示器显示静态省略号，微光不高亮，
 * 中断提示直接跳到终态。不可见的指示器停止推进，重新可见时从当前帧继续。
 */
import { TIMING } from "./timing";

/** 10 个盲文点阵帧，80ms 一帧，无缝循环。 */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
export const SPINNER_FRAME_MS = TIMING.spinnerFrameMs;
export const SHIMMER_STEP_MS = TIMING.shimmerStepMs;
export const INTERRUPT_BLINK_MS = TIMING.interruptBlinkMs;
/** 关闭动画时的静态指示符。 */
export const STATIC_INDICATOR = "…";

export interface AnimationOptions {
  /** false 关闭动画；默认开启。 */
  readonly animations?: boolean;
}

const animationsOn = (options: AnimationOptions): boolean => options.animations !== false;

/** 旋转指示器帧；关闭动画时为静态省略号。 */
export function spinnerFrameAt(elapsedMs: number, options: AnimationOptions = {}): string {
  if (!animationsOn(options)) return STATIC_INDICATOR;
  const index = Math.floor(Math.max(0, elapsedMs) / SPINNER_FRAME_MS) % SPINNER_FRAMES.length;
  return SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0];
}

/** 微光高亮位置；关闭动画时不高亮（undefined）。 */
export function shimmerIndex(textLength: number, elapsedMs: number, options: AnimationOptions = {}): number | undefined {
  if (!animationsOn(options) || textLength <= 0) return undefined;
  return Math.floor(Math.max(0, elapsedMs) / SHIMMER_STEP_MS) % textLength;
}

/** 中断提示闪烁的可见度 0→1，约 220ms；关闭动画时直接为终态 1。 */
export function interruptBlinkOpacity(elapsedMs: number, options: AnimationOptions = {}): number {
  if (!animationsOn(options)) return 1;
  const ratio = Math.max(0, elapsedMs) / INTERRUPT_BLINK_MS;
  return Math.min(1, ratio);
}

export interface SpinnerClock {
  /** 切换可见性；隐藏期间不计时。 */
  setVisible(visible: boolean, nowMs?: number): void;
  /** 已累计的可见时长。 */
  elapsed(nowMs?: number): number;
  /** 当前可见时长对应的帧；隐藏时保留最后一帧。 */
  frame(nowMs?: number, options?: AnimationOptions): string;
}

/**
 * 可见性累计时钟：不可见时停止推进，重新可见时从当前帧继续。
 * now 可注入以便测试；默认使用墙钟。
 */
export function createSpinnerClock(startMs = 0): SpinnerClock {
  let visible = true;
  let since = startMs;
  let accumulated = 0;
  let lastFrameMs = 0;
  const settle = (now: number): void => {
    if (!visible) return;
    const delta = Math.max(0, now - since);
    accumulated += delta;
    since = now;
  };
  return {
    setVisible(next, nowMs) {
      const now = nowMs ?? Date.now();
      settle(now);
      visible = next;
      since = now;
    },
    elapsed(nowMs) {
      settle(nowMs ?? Date.now());
      return accumulated;
    },
    frame(nowMs, options = {}) {
      const now = nowMs ?? Date.now();
      settle(now);
      lastFrameMs = accumulated;
      return spinnerFrameAt(lastFrameMs, options);
    },
  };
}
