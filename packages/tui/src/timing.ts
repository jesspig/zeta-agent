/**
 * 可观察时序：统一登记交互时限，并提供可注入时钟的节流、去抖、
 * 延迟出现与轮询原语。所有时间单位为毫秒。
 *
 * 可注入时钟让边界断言（恰好超时、重复触发）不依赖墙钟；
 * 真实异步路径由 systemClock 覆盖。
 */
import { DEFAULT_LEADER_TIMEOUT_MS } from "./keymap-keys";

/** 交互时限登记表；数值来源见反馈、时序与覆盖层规格。 */
export const TIMING = Object.freeze({
  /** 短暂提示默认时长（T-02、Y-05）。 */
  toastDefaultMs: 5000,
  /** 迁移失败提示停留更久（Y-06）。 */
  toastMigrationErrorMs: 10000,
  /** 中断运行中会话的二次确认窗口（C-01）。 */
  interruptConfirmMs: 5000,
  /** 行内前端退出二次确认窗口（C-03）。 */
  inlineExitConfirmMs: 5000,
  /** 启动加载指示延迟出现（Y-01）。 */
  startupLoaderDelayMs: 500,
  /** 启动加载指示出现后最短保留时间（Y-01）。 */
  startupLoaderMinVisibleMs: 3000,
  /** 后台化提示延迟（Y-02）。 */
  backgroundHintDelayMs: 3000,
  /** 迁移进度轮询间隔（Y-03）。 */
  migrationPollMs: 1000,
  /** 迁移连续瞬时失败上限（Y-03）。 */
  migrationMaxConsecutiveFailures: 30,
  /** 授权状态轮询间隔（Y-04）。 */
  authorizationPollMs: 500,
  /** 旋转指示器帧间隔（Y-07）。 */
  spinnerFrameMs: 80,
  /** 微光高亮步进。 */
  shimmerStepMs: 80,
  /** 中断提示闪烁过渡（关闭动画时直接跳到终态）。 */
  interruptBlinkMs: 220,
  /** 前缀键等待，与键位内核的 leader 超时保持同一来源（Y-08）。 */
  prefixKeyMs: DEFAULT_LEADER_TIMEOUT_MS,
});

export interface TimerHandle {
  readonly id: number;
}

/** 最小可注入时钟接口。 */
export interface Clock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/** 真实墙钟。 */
export function systemClock(): Clock {
  let nextId = 1;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  return {
    now: () => Date.now(),
    setTimeout(callback, delayMs) {
      const id = nextId++;
      const timer = setTimeout(() => {
        timers.delete(id);
        callback();
      }, Math.max(0, delayMs));
      timers.set(id, timer);
      return { id };
    },
    clearTimeout(handle) {
      const timer = timers.get(handle.id);
      if (timer === undefined) return;
      clearTimeout(timer);
      timers.delete(handle.id);
    },
  };
}

export interface ManualClock extends Clock {
  /** 推进时间并按到期顺序同步执行定时器。 */
  advance(ms: number): void;
  /** 尚未执行的定时器到期时间（升序）。 */
  pending(): readonly number[];
}

/** 手动时钟：测试中精确控制边界，不依赖真实等待。 */
export function createManualClock(startMs = 0): ManualClock {
  interface Scheduled {
    readonly id: number;
    readonly at: number;
    readonly seq: number;
    readonly callback: () => void;
  }
  let now = startMs;
  let nextId = 1;
  let seq = 0;
  let timers: Scheduled[] = [];
  const sort = (items: Scheduled[]): Scheduled[] =>
    [...items].sort((a, b) => a.at - b.at || a.seq - b.seq);
  return {
    now: () => now,
    setTimeout(callback, delayMs) {
      const id = nextId++;
      timers.push({ id, at: now + Math.max(0, delayMs), seq: seq++, callback });
      return { id };
    },
    clearTimeout(handle) {
      timers = timers.filter((timer) => timer.id !== handle.id);
    },
    advance(ms) {
      const target = now + Math.max(0, ms);
      for (;;) {
        const next = sort(timers)[0];
        if (next === undefined || next.at > target) break;
        timers = timers.filter((timer) => timer.id !== next.id);
        now = next.at;
        next.callback();
      }
      now = target;
    },
    pending: () => sort(timers).map((timer) => timer.at),
  };
}

export interface Throttled<Args extends readonly unknown[]> {
  (...args: Args): void;
  /** 立即执行待处理的尾调用。 */
  flush(): void;
  /** 丢弃待处理的尾调用。 */
  cancel(): void;
}

/** 节流：前缘立即执行，窗口内合并为一次尾调用（使用最后一次参数）。 */
export function throttle<Args extends readonly unknown[]>(
  fn: (...args: Args) => void,
  intervalMs: number,
  clock: Clock = systemClock(),
): Throttled<Args> {
  let lastRunAt: number | undefined;
  let timer: TimerHandle | undefined;
  let pendingArgs: Args | undefined;
  const run = (args: Args): void => {
    lastRunAt = clock.now();
    fn(...args);
  };
  const throttled = ((...args: Args): void => {
    pendingArgs = args;
    const elapsed = lastRunAt === undefined ? intervalMs : clock.now() - lastRunAt;
    if (timer === undefined && elapsed >= intervalMs) {
      pendingArgs = undefined;
      run(args);
      return;
    }
    if (timer !== undefined) return;
    timer = clock.setTimeout(() => {
      timer = undefined;
      const queued = pendingArgs;
      pendingArgs = undefined;
      if (queued !== undefined) run(queued);
    }, Math.max(0, intervalMs - elapsed));
  }) as Throttled<Args>;
  throttled.flush = () => {
    if (timer !== undefined) {
      clock.clearTimeout(timer);
      timer = undefined;
    }
    const queued = pendingArgs;
    pendingArgs = undefined;
    if (queued !== undefined) run(queued);
  };
  throttled.cancel = () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    pendingArgs = undefined;
  };
  return throttled;
}

export interface Debounced<Args extends readonly unknown[]> {
  (...args: Args): void;
  /** 立即执行待处理的调用。 */
  flush(): void;
  cancel(): void;
}

/** 去抖：最后一次调用后延迟触发；每次调用重新计时。 */
export function debounce<Args extends readonly unknown[]>(
  fn: (...args: Args) => void,
  delayMs: number,
  clock: Clock = systemClock(),
): Debounced<Args> {
  let timer: TimerHandle | undefined;
  let pendingArgs: Args | undefined;
  const debounced = ((...args: Args): void => {
    pendingArgs = args;
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      timer = undefined;
      const queued = pendingArgs;
      pendingArgs = undefined;
      if (queued !== undefined) fn(...queued);
    }, Math.max(0, delayMs));
  }) as Debounced<Args>;
  debounced.flush = () => {
    if (timer !== undefined) {
      clock.clearTimeout(timer);
      timer = undefined;
    }
    const queued = pendingArgs;
    pendingArgs = undefined;
    if (queued !== undefined) fn(...queued);
  };
  debounced.cancel = () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    pendingArgs = undefined;
  };
  return debounced;
}

export type DelayedVisibilityState = "hidden" | "pending" | "visible" | "lingering";

export interface DelayedVisibilityOptions {
  readonly delayMs: number;
  readonly minVisibleMs: number;
  readonly clock?: Clock;
  readonly onChange?: (visible: boolean) => void;
}

export interface DelayedVisibility {
  /** 工作开始：延迟后出现。 */
  begin(): void;
  /** 工作结束：未出现则永不再出现；已出现则至少保留最短时间。 */
  end(): void;
  visible(nowMs?: number): boolean;
  state(nowMs?: number): DelayedVisibilityState;
  dispose(): void;
}

/**
 * 延迟出现且最短可见：启动慢才出现，出现后不会一闪而过。
 * 未出现前结束则完全跳过；出现后结束则等到最短时间再消失。
 */
export function createDelayedVisibility(options: DelayedVisibilityOptions): DelayedVisibility {
  const clock = options.clock ?? systemClock();
  let startedAt: number | undefined;
  let shownAt: number | undefined;
  let endedAt: number | undefined;
  let timer: TimerHandle | undefined;
  let lastVisible = false;

  const isVisible = (now: number): boolean => {
    if (startedAt === undefined) return false;
    // 未出现就结束：整个指示器跳过，绝不补闪。
    if (shownAt === undefined && endedAt !== undefined && endedAt < startedAt + options.delayMs) return false;
    if (shownAt === undefined && now - startedAt >= options.delayMs) shownAt = startedAt + options.delayMs;
    if (shownAt === undefined) return false;
    if (endedAt === undefined) return true;
    return now < Math.max(endedAt, shownAt + options.minVisibleMs);
  };

  const emit = (now: number): void => {
    const visible = isVisible(now);
    if (visible === lastVisible) return;
    lastVisible = visible;
    options.onChange?.(visible);
  };

  const schedule = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    if (startedAt === undefined) return;
    const now = clock.now();
    if (shownAt === undefined && endedAt !== undefined && endedAt < startedAt + options.delayMs) return;
    let due: number | undefined;
    if (shownAt === undefined) due = startedAt + options.delayMs;
    else if (endedAt !== undefined) due = Math.max(endedAt, shownAt + options.minVisibleMs);
    if (due === undefined || due <= now) {
      emit(now);
      return;
    }
    timer = clock.setTimeout(() => {
      timer = undefined;
      emit(clock.now());
      schedule();
    }, due - now);
  };

  return {
    begin() {
      startedAt = clock.now();
      endedAt = undefined;
      shownAt = undefined;
      schedule();
    },
    end() {
      endedAt = clock.now();
      schedule();
    },
    visible: (nowMs) => isVisible(nowMs ?? clock.now()),
    state(nowMs) {
      const now = nowMs ?? clock.now();
      if (startedAt === undefined) return "hidden";
      if (isVisible(now)) {
        if (endedAt === undefined) return "visible";
        return "lingering";
      }
      if (shownAt === undefined) return "pending";
      return "hidden";
    },
    dispose() {
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
      startedAt = undefined;
      shownAt = undefined;
      endedAt = undefined;
    },
  };
}

export interface PollLoopOptions {
  readonly intervalMs: number;
  readonly maxConsecutiveFailures?: number;
  /** 返回 true 表示本次成功，false 表示瞬时失败；抛错按失败计。 */
  readonly onTick: () => boolean;
  readonly onGiveUp?: (failures: number) => void;
  readonly clock?: Clock;
}

export interface PollLoop {
  start(): void;
  stop(): void;
  ticks(): number;
  failures(): number;
  gaveUp(): boolean;
}

/** 周期轮询：连续瞬时失败达到上限后放弃并报错，成功一次重置计数。 */
export function createPollLoop(options: PollLoopOptions): PollLoop {
  const clock = options.clock ?? systemClock();
  const maxFailures = options.maxConsecutiveFailures ?? Number.POSITIVE_INFINITY;
  let timer: TimerHandle | undefined;
  let tickCount = 0;
  let failureCount = 0;
  let givenUp = false;

  const schedule = (): void => {
    timer = clock.setTimeout(() => {
      timer = undefined;
      tickCount += 1;
      let ok = false;
      try {
        ok = options.onTick();
      } catch {
        ok = false;
      }
      if (ok) {
        failureCount = 0;
      } else {
        failureCount += 1;
        if (failureCount >= maxFailures) {
          givenUp = true;
          options.onGiveUp?.(failureCount);
          return;
        }
      }
      schedule();
    }, options.intervalMs);
  };

  return {
    start() {
      if (givenUp || timer !== undefined) return;
      schedule();
    },
    stop() {
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    },
    ticks: () => tickCount,
    failures: () => failureCount,
    gaveUp: () => givenUp,
  };
}
