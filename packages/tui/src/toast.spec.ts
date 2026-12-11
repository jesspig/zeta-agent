import { describe, expect, test } from "bun:test";
import { createManualClock } from "./timing";
import { createToastController, toastFromError, toastMaxWidth } from "./toast";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("T-39 toast 类型、时长与排他", () => {
  test("默认 5000ms；四种类型与自定义时长", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    toasts.push({ message: "默认", kind: "info" });
    expect(toasts.snapshot().current?.durationMs).toBe(5000);
    expect(toasts.snapshot().current?.kind).toBe("info");
    for (const kind of ["success", "warning", "error"] as const) {
      toasts.push({ message: kind, kind, durationMs: 100 });
      expect(toasts.snapshot().current?.kind).toBe(kind);
      expect(toasts.snapshot().current?.durationMs).toBe(100);
    }
    expect(toasts.snapshot().queue).toEqual([]);
  });

  test("同一时刻只显示一条；无排队时新提示替换并重新计时", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    toasts.push({ message: "A" });
    clock.advance(3000);
    toasts.push({ message: "B" });
    expect(toasts.snapshot().current?.message).toBe("B");
    expect(toasts.snapshot().queue).toEqual([]);
    clock.advance(4999);
    expect(toasts.snapshot().current?.message).toBe("B");
    clock.advance(1);
    expect(toasts.snapshot().current).toBeUndefined();
  });

  test("当前提示暂停或队列非空时追加；到下一条时重新计时", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    toasts.push({ message: "A", durationMs: 1000 });
    toasts.hover(true);
    toasts.push({ message: "B", durationMs: 2000 });
    toasts.push({ message: "C", durationMs: 3000 });
    expect(toasts.snapshot().current?.message).toBe("A");
    expect(toasts.snapshot().queue.map((entry) => entry.message)).toEqual(["B", "C"]);
    toasts.hover(false);
    clock.advance(1000);
    expect(toasts.snapshot().current?.message).toBe("B");
    clock.advance(1999);
    expect(toasts.snapshot().current?.message).toBe("B");
    clock.advance(1);
    expect(toasts.snapshot().current?.message).toBe("C");
  });
});

describe("T-39 toast 悬停、点击与动作", () => {
  test("悬停保留剩余时间，离开后按剩余时间继续", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    toasts.push({ message: "A" });
    clock.advance(2000);
    toasts.hover(true);
    clock.advance(10_000);
    expect(toasts.snapshot().current?.message).toBe("A");
    expect(toasts.snapshot().paused).toBe(true);
    expect(toasts.snapshot().remainingMs).toBe(3000);
    toasts.hover(false);
    clock.advance(2999);
    expect(toasts.snapshot().current?.message).toBe("A");
    clock.advance(1);
    expect(toasts.snapshot().current).toBeUndefined();
  });

  test("点击先关闭当前提示，再执行动作", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    const order: string[] = [];
    toasts.push({
      message: "已复制",
      action: { name: "打开", run: () => order.push("action") },
    });
    toasts.hover(true);
    toasts.push({ message: "排队", durationMs: 100 });
    toasts.click();
    order.push("after");
    expect(order).toEqual(["action", "after"]);
    expect(toasts.snapshot().current?.message).toBe("排队");
  });

  test("无动作时点击只关闭；来源会话被保留但点击不跳转", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    const source = { id: "ses-1", title: "会话一" };
    toasts.push({ message: "无动作", sourceSession: source });
    expect(toasts.snapshot().current?.sourceSession).toEqual(source);
    toasts.click();
    expect(toasts.snapshot().current).toBeUndefined();
  });

  test("错误对象转为可读错误提示", () => {
    const input = toastFromError(new Error("连接失败"));
    expect(input.kind).toBe("error");
    expect(input.message).toBe("连接失败");
    expect(toastFromError("纯文本").message).toBe("纯文本");
    expect(toastFromError(undefined).message).toBe("发生未知错误");
  });

  test("标题与动作提示由视图使用，模型原样保留", () => {
    const clock = createManualClock();
    const toasts = createToastController({ clock });
    toasts.push({ message: "正文", title: "标题", action: { name: "重试", run: () => {} } });
    expect(toasts.snapshot().current?.title).toBe("标题");
    expect(toasts.snapshot().current?.action?.name).toBe("重试");
  });
});

describe("T-39 toast 时间戳日志", () => {
  test("记录替换、重复触发与恰好到期的时刻", () => {
    const clock = createManualClock();
    const log: string[] = [];
    const toasts = createToastController({ clock });
    toasts.subscribe(() => {
      const snapshot = toasts.snapshot();
      log.push(`${clock.now()}:${snapshot.current?.message ?? "-"}:${snapshot.queue.length}`);
    });
    toasts.push({ message: "A", durationMs: 100 });
    clock.advance(100);
    toasts.push({ message: "B", durationMs: 100 });
    toasts.push({ message: "C", durationMs: 100 });
    clock.advance(99);
    clock.advance(1);
    expect(log).toEqual(["0:A:0", "100:-:0", "100:B:0", "100:C:0", "200:-:0"]);
  });
});

describe("T-39 toast 宽度与真实异步", () => {
  test("最大宽度取 60 与终端宽度减 6 的较小者", () => {
    expect(toastMaxWidth(200)).toBe(60);
    expect(toastMaxWidth(50)).toBe(44);
    expect(toastMaxWidth(6)).toBe(1);
  });

  test("墙钟下计时结束自动关闭", async () => {
    const toasts = createToastController();
    toasts.push({ message: "短提示", durationMs: 30 });
    await sleep(10);
    expect(toasts.snapshot().current?.message).toBe("短提示");
    await sleep(35);
    expect(toasts.snapshot().current).toBeUndefined();
    toasts.dispose();
  });
});
