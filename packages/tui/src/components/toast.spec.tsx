import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createToastController } from "../toast";
import { createManualClock } from "../timing";
import { ToastView } from "./toast";

function snapshotWith(input: Parameters<ReturnType<typeof createToastController>["push"]>[0], queued = 0) {
  const toasts = createToastController({ clock: createManualClock() });
  toasts.push(input);
  if (queued > 0) {
    toasts.hover(true);
    for (let index = 0; index < queued; index += 1) toasts.push({ message: "排队 " + index });
  }
  return toasts.snapshot();
}

describe("T-39 toast 视图", () => {
  test("无标题：正文与关闭标记同一行，右上角定位", async () => {
    const snapshot = snapshotWith({ message: "已保存" });
    const setup = await testRender(() => <ToastView snapshot={snapshot} terminalWidth={40} />, { width: 40, height: 8 });
    try {
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(frame).toContain("已保存");
      expect(frame).toContain("×");
      const rows = frame.split("\n");
      const border = rows.find((row) => row.includes("╭")) ?? "";
      expect(border.indexOf("╭")).toBe(4);
      expect(border.trimEnd().length).toBe(38);
      expect(rows.findIndex((row) => row.includes("已保存"))).toBeGreaterThanOrEqual(1);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("有标题：标题独占一行，动作提示与排队计数可见", async () => {
    const snapshot = snapshotWith({ message: "正文", title: "同步失败", action: { name: "重试", run: () => {} } }, 2);
    const setup = await testRender(() => <ToastView snapshot={snapshot} terminalWidth={80} />, { width: 80, height: 10 });
    try {
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(frame).toContain("同步失败");
      expect(frame).toContain("正文");
      expect(frame).toContain("› 重试");
      expect(frame).toContain("另有 2 条");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("四种类型都可渲染且宽度不超过终端", async () => {
    const labels = { info: "信息", success: "成功", warning: "警告", error: "错误" } as const;
    for (const kind of ["info", "success", "warning", "error"] as const) {
      const snapshot = snapshotWith({ kind, message: labels[kind] });
      const setup = await testRender(() => <ToastView snapshot={snapshot} terminalWidth={20} />, { width: 20, height: 6 });
      try {
        await setup.renderOnce();
        const frame = setup.captureCharFrame();
        expect(frame).toContain(labels[kind]);
        for (const row of frame.split("\n")) expect(row.length).toBeLessThanOrEqual(20);
      } finally {
        setup.renderer.destroy();
      }
    }
  });
});
