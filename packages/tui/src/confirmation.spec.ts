import { describe, expect, test } from "bun:test";
import { TIMING, createManualClock } from "./timing";
import { createConfirmGate } from "./confirmation";

describe("T-39 二次确认：中断与行内退出（5000ms）", () => {
  test("第二次按在同一会话上才中断；恰好 5000ms 时已过期", () => {
    const clock = createManualClock();
    const states: boolean[] = [];
    const gate = createConfirmGate({ timeoutMs: TIMING.interruptConfirmMs, clock, onChange: (state) => states.push(state.armed) });
    expect(gate.press("ses-1")).toBe("armed");
    expect(gate.state().armed).toBe(true);
    expect(gate.state().remainingMs).toBe(5000);
    clock.advance(4999);
    expect(gate.press("ses-1")).toBe("confirmed");
    expect(gate.state().armed).toBe(false);
    expect(states).toEqual([true, false]);
  });

  test("超时后自动清除；再次按键重新计时", () => {
    const clock = createManualClock();
    const gate = createConfirmGate({ timeoutMs: TIMING.interruptConfirmMs, clock });
    gate.press("ses-1");
    clock.advance(5000);
    expect(gate.state().armed).toBe(false);
    expect(gate.press("ses-1")).toBe("expired");
    expect(gate.state().armed).toBe(true);
    clock.advance(4999);
    expect(gate.press("ses-1")).toBe("confirmed");
  });

  test("选中项改变后必须重新按两次", () => {
    const clock = createManualClock();
    const gate = createConfirmGate({ timeoutMs: TIMING.interruptConfirmMs, clock });
    gate.press("ses-1");
    clock.advance(1000);
    expect(gate.press("ses-2")).toBe("armed");
    expect(gate.state().itemId).toBe("ses-2");
    expect(gate.press("ses-2")).toBe("confirmed");
  });

  test("行内前端退出同样使用 5000ms 窗口", () => {
    const clock = createManualClock();
    const gate = createConfirmGate({ timeoutMs: TIMING.inlineExitConfirmMs, clock });
    gate.press();
    clock.advance(4999);
    expect(gate.press()).toBe("confirmed");
  });
});

describe("T-39 二次确认：时间戳日志", () => {
  test("记录待确认、超时清除、重新计时与确认的时刻", () => {
    const clock = createManualClock(1000);
    const log: string[] = [];
    const gate = createConfirmGate({
      timeoutMs: 5000,
      clock,
      onChange: (state) => log.push(`${clock.now()}:${state.armed ? "armed" : "cleared"}`),
    });
    gate.press("ses-1");
    clock.advance(5000);
    expect(gate.press("ses-1")).toBe("expired");
    clock.advance(4999);
    expect(gate.press("ses-1")).toBe("confirmed");
    expect(log).toEqual(["1000:armed", "6000:cleared", "6000:armed", "10999:cleared"]);
  });
});

describe("T-39 二次确认：删除（无自动过期）", () => {
  test("不设超时则不自动过期；移动选中项或关闭清除", () => {
    const clock = createManualClock();
    const gate = createConfirmGate({ timeoutMs: null, clock });
    gate.press("session-1");
    clock.advance(60 * 60 * 1000);
    expect(gate.state().armed).toBe(true);
    expect(gate.state().remainingMs).toBeUndefined();
    expect(gate.press("session-1")).toBe("confirmed");
    gate.press("session-2");
    gate.reset();
    expect(gate.state().armed).toBe(false);
    expect(gate.press("session-2")).toBe("armed");
  });

  test("不同条目不会继承上一条的确认", () => {
    const clock = createManualClock();
    const gate = createConfirmGate({ timeoutMs: null, clock });
    gate.press("stash-1");
    expect(gate.press("stash-2")).toBe("armed");
    expect(gate.press("stash-1")).toBe("armed");
    expect(gate.press("stash-1")).toBe("confirmed");
  });
});
