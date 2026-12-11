import { describe, expect, test } from "bun:test";
import {
  INTERRUPT_BLINK_MS,
  SHIMMER_STEP_MS,
  SPINNER_FRAMES,
  STATIC_INDICATOR,
  createSpinnerClock,
  interruptBlinkOpacity,
  shimmerIndex,
  spinnerFrameAt,
} from "./animation";

describe("T-39 旋转指示器", () => {
  test("10 帧盲文，每 80ms 推进并无缝循环", () => {
    expect(SPINNER_FRAMES).toHaveLength(10);
    expect(spinnerFrameAt(0)).toBe("⠋");
    expect(spinnerFrameAt(79)).toBe("⠋");
    expect(spinnerFrameAt(80)).toBe("⠙");
    expect(spinnerFrameAt(799)).toBe("⠏");
    expect(spinnerFrameAt(800)).toBe("⠋");
    expect(spinnerFrameAt(-5)).toBe("⠋");
  });

  test("关闭动画时显示静态省略号", () => {
    expect(spinnerFrameAt(0, { animations: false })).toBe(STATIC_INDICATOR);
    expect(spinnerFrameAt(10_000, { animations: false })).toBe(STATIC_INDICATOR);
  });

  test("不可见时停止推进，重新可见时从当前帧继续", () => {
    const clock = createSpinnerClock(0);
    expect(clock.frame(100)).toBe("⠙");
    clock.setVisible(false, 100);
    expect(clock.elapsed(1000)).toBe(100);
    expect(clock.frame(5000)).toBe("⠙");
    clock.setVisible(true, 5000);
    expect(clock.elapsed(5080)).toBe(180);
    expect(clock.frame(5080)).toBe("⠹");
  });
});

describe("T-39 微光与中断闪烁", () => {
  test("微光每 80ms 步进并按文本长度回绕；关闭动画不高亮", () => {
    expect(SHIMMER_STEP_MS).toBe(80);
    expect(shimmerIndex(4, 0)).toBe(0);
    expect(shimmerIndex(4, 79)).toBe(0);
    expect(shimmerIndex(4, 80)).toBe(1);
    expect(shimmerIndex(4, 320)).toBe(0);
    expect(shimmerIndex(4, 80, { animations: false })).toBeUndefined();
    expect(shimmerIndex(0, 80)).toBeUndefined();
  });

  test("中断闪烁约 220ms 到终态；关闭动画直接跳到终态", () => {
    expect(INTERRUPT_BLINK_MS).toBe(220);
    expect(interruptBlinkOpacity(0)).toBe(0);
    expect(interruptBlinkOpacity(110)).toBe(0.5);
    expect(interruptBlinkOpacity(220)).toBe(1);
    expect(interruptBlinkOpacity(500)).toBe(1);
    expect(interruptBlinkOpacity(0, { animations: false })).toBe(1);
  });
});