import { describe, expect, test } from "bun:test";
import {
  TIMING,
  createDelayedVisibility,
  createManualClock,
  createPollLoop,
  debounce,
  systemClock,
  throttle,
} from "./timing";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("T-39 时序常量", () => {
  test("规格登记的时限与容差来源一致", () => {
    expect(TIMING.toastDefaultMs).toBe(5000);
    expect(TIMING.toastMigrationErrorMs).toBe(10000);
    expect(TIMING.interruptConfirmMs).toBe(5000);
    expect(TIMING.inlineExitConfirmMs).toBe(5000);
    expect(TIMING.startupLoaderDelayMs).toBe(500);
    expect(TIMING.startupLoaderMinVisibleMs).toBe(3000);
    expect(TIMING.backgroundHintDelayMs).toBe(3000);
    expect(TIMING.migrationPollMs).toBe(1000);
    expect(TIMING.migrationMaxConsecutiveFailures).toBe(30);
    expect(TIMING.authorizationPollMs).toBe(500);
    expect(TIMING.spinnerFrameMs).toBe(80);
    expect(TIMING.shimmerStepMs).toBe(80);
    expect(TIMING.interruptBlinkMs).toBe(220);
    expect(TIMING.prefixKeyMs).toBe(2000);
    expect(Object.isFrozen(TIMING)).toBe(true);
  });
});

describe("T-39 可注入时钟", () => {
  test("按到期时间与登记顺序执行，推进不越过目标", () => {
    const clock = createManualClock(100);
    const log: string[] = [];
    clock.setTimeout(() => log.push("late@" + clock.now()), 30);
    clock.setTimeout(() => log.push("early@" + clock.now()), 10);
    clock.setTimeout(() => log.push("tie@" + clock.now()), 10);
    expect(clock.pending()).toEqual([110, 110, 130]);
    clock.advance(9);
    expect(log).toEqual([]);
    clock.advance(1);
    expect(log).toEqual(["early@110", "tie@110"]);
    clock.advance(20);
    expect(log).toEqual(["early@110", "tie@110", "late@130"]);
  });

  test("清除的定时器不再执行", () => {
    const clock = createManualClock();
    const log: string[] = [];
    const handle = clock.setTimeout(() => log.push("gone"), 50);
    clock.setTimeout(() => log.push("kept"), 60);
    clock.clearTimeout(handle);
    clock.advance(100);
    expect(log).toEqual(["kept"]);
  });
});

describe("T-39 节流与去抖", () => {
  test("节流：前缘立即执行，窗口内合并为一次尾调用", () => {
    const clock = createManualClock();
    const calls: number[] = [];
    const throttled = throttle((value: number) => calls.push(value), 100, clock);
    throttled(1);
    throttled(2);
    throttled(3);
    expect(calls).toEqual([1]);
    clock.advance(99);
    expect(calls).toEqual([1]);
    clock.advance(1);
    expect(calls).toEqual([1, 3]);
    throttled(4);
    expect(calls).toEqual([1, 3]);
    clock.advance(100);
    expect(calls).toEqual([1, 3, 4]);
  });

  test("节流：flush 立即执行尾调用，cancel 丢弃", () => {
    const clock = createManualClock();
    const calls: string[] = [];
    const throttled = throttle((value: string) => calls.push(value), 100, clock);
    throttled("a");
    throttled("b");
    throttled.flush();
    expect(calls).toEqual(["a", "b"]);
    throttled("c");
    throttled.cancel();
    clock.advance(200);
    expect(calls).toEqual(["a", "b"]);
  });

  test("去抖：每次调用重新计时，只在静默后触发一次", () => {
    const clock = createManualClock();
    const calls: string[] = [];
    const debounced = debounce((value: string) => calls.push(value), 100, clock);
    debounced("a");
    clock.advance(60);
    debounced("b");
    clock.advance(99);
    expect(calls).toEqual([]);
    clock.advance(1);
    expect(calls).toEqual(["b"]);
  });
});

describe("T-39 延迟出现与最短可见", () => {
  test("499ms 不出现，500ms 出现；结束后至少保留 3000ms", () => {
    const clock = createManualClock();
    const changes: boolean[] = [];
    const visibility = createDelayedVisibility({
      delayMs: TIMING.startupLoaderDelayMs,
      minVisibleMs: TIMING.startupLoaderMinVisibleMs,
      clock,
      onChange: (visible) => changes.push(visible),
    });
    visibility.begin();
    clock.advance(499);
    expect(visibility.visible()).toBe(false);
    expect(visibility.state()).toBe("pending");
    clock.advance(1);
    expect(visibility.visible()).toBe(true);
    expect(visibility.state()).toBe("visible");
    clock.advance(100);
    visibility.end();
    expect(visibility.state()).toBe("lingering");
    clock.advance(2899);
    expect(visibility.visible()).toBe(true);
    clock.advance(1);
    expect(visibility.visible()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  test("未出现即结束则完全跳过", () => {
    const clock = createManualClock();
    const changes: boolean[] = [];
    const visibility = createDelayedVisibility({
      delayMs: 500,
      minVisibleMs: 3000,
      clock,
      onChange: (visible) => changes.push(visible),
    });
    visibility.begin();
    clock.advance(200);
    visibility.end();
    clock.advance(5000);
    expect(visibility.visible()).toBe(false);
    expect(changes).toEqual([]);
  });

  test("可见区间是半开区间：恰好到期时隐藏", () => {
    const clock = createManualClock();
    const visibility = createDelayedVisibility({ delayMs: 10, minVisibleMs: 20, clock });
    visibility.begin();
    clock.advance(10);
    expect(visibility.visible()).toBe(true);
    clock.advance(5);
    visibility.end();
    clock.advance(15);
    expect(visibility.visible()).toBe(false);
  });
});

describe("T-39 轮询", () => {
  test("每 1000ms 一次；连续 30 次失败后放弃", () => {
    const clock = createManualClock();
    let gaveUp = 0;
    const poll = createPollLoop({
      intervalMs: TIMING.migrationPollMs,
      maxConsecutiveFailures: TIMING.migrationMaxConsecutiveFailures,
      onTick: () => false,
      onGiveUp: (failures) => {
        gaveUp = failures;
      },
      clock,
    });
    poll.start();
    clock.advance(999);
    expect(poll.ticks()).toBe(0);
    clock.advance(1);
    expect(poll.ticks()).toBe(1);
    clock.advance(1000 * 28);
    expect(poll.ticks()).toBe(29);
    expect(gaveUp).toBe(0);
    clock.advance(1000);
    expect(poll.ticks()).toBe(30);
    expect(poll.failures()).toBe(30);
    expect(gaveUp).toBe(30);
    expect(poll.gaveUp()).toBe(true);
    clock.advance(5000);
    expect(poll.ticks()).toBe(30);
  });

  test("成功一次重置连续失败计数；stop 取消后续", () => {
    const clock = createManualClock();
    let outcome = false;
    const poll = createPollLoop({
      intervalMs: TIMING.authorizationPollMs,
      maxConsecutiveFailures: 3,
      onTick: () => outcome,
      clock,
    });
    poll.start();
    clock.advance(500);
    clock.advance(500);
    expect(poll.failures()).toBe(2);
    outcome = true;
    clock.advance(500);
    expect(poll.failures()).toBe(0);
    outcome = false;
    clock.advance(500);
    clock.advance(500);
    expect(poll.gaveUp()).toBe(false);
    poll.stop();
    clock.advance(5000);
    expect(poll.gaveUp()).toBe(false);
    expect(poll.ticks()).toBe(5);
  });
});

describe("T-39 真实异步端到端", () => {
  test("墙钟下延迟出现与最短可见按真实时间生效", async () => {
    const clock = systemClock();
    const visibility = createDelayedVisibility({ delayMs: 10, minVisibleMs: 30, clock });
    visibility.begin();
    expect(visibility.visible()).toBe(false);
    await sleep(18);
    expect(visibility.visible()).toBe(true);
    visibility.end();
    expect(visibility.visible()).toBe(true);
    await sleep(35);
    expect(visibility.visible()).toBe(false);
    visibility.dispose();
  });
});
