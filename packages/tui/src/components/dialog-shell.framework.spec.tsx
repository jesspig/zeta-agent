import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "../theme-context";
import { DialogStackProvider, createDialogStack } from "./dialog-stack";
import {
  DIALOG_SIZE_WIDTH,
  DialogShell,
  dialogWidth,
  listVisibleHeight,
  resolveEscape,
} from "./dialog-shell";

describe("对话框壳：尺寸与关闭优先级", () => {
  test("宽度取声明值与终端宽度减 2 的较小者", () => {
    expect(DIALOG_SIZE_WIDTH).toEqual({ medium: 60, large: 88, xlarge: 116 });
    expect(dialogWidth(60, 120)).toBe(60);
    expect(dialogWidth(88, 80)).toBe(78);
    expect(dialogWidth(116, 40)).toBe(38);
    expect(dialogWidth(10, 80)).toBe(20);
  });

  test("列表高度上限为终端一半向下取整减 6", () => {
    expect(listVisibleHeight(24, 20)).toBe(6);
    expect(listVisibleHeight(40, 20)).toBe(14);
    expect(listVisibleHeight(24, 2)).toBe(2);
    expect(listVisibleHeight(10, 5)).toBe(1);
  });

  test("转义优先级：清选择 → 清输入 → 关闭", () => {
    expect(resolveEscape({ hasSelection: true, editorText: "abc" })).toBe("clear-selection");
    expect(resolveEscape({ hasSelection: false, editorText: "abc" })).toBe("clear-editor");
    expect(resolveEscape({ hasSelection: false, editorText: "" })).toBe("close");
  });
});

describe("对话框壳：结构与交互", () => {
  test("footer 次要动作靠左、主要动作靠右", async () => {
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <DialogShell
            title="分组"
            footer={[
              { id: "secondary", label: "次要", key: "Esc" },
              { id: "primary", label: "主要", key: "Enter", group: "primary" },
            ]}
          >
            <text>内容</text>
          </DialogShell>
        </ThemeProvider>
      ),
      { width: 80, height: 24 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("次要") && frame.includes("主要"));
      const line = setup.captureCharFrame().split("\n").find((row) => row.includes("次要") && row.includes("主要"));
      expect(line).toBeDefined();
      expect(line!.indexOf("次要")).toBeLessThan(line!.indexOf("主要"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("窄屏（<60 列）footer 纵向排列", async () => {
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <DialogShell
            title="窄"
            width={40}
            footer={[
              { id: "secondary", label: "次要", key: "Esc" },
              { id: "primary", label: "主要", key: "Enter", group: "primary" },
            ]}
          >
            <text>内容</text>
          </DialogShell>
        </ThemeProvider>
      ),
      { width: 50, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("次要") && frame.includes("主要"));
      const rows = setup.captureCharFrame().split("\n");
      const secondaryRow = rows.findIndex((row) => row.includes("次要"));
      const primaryRow = rows.findIndex((row) => row.includes("主要"));
      expect(secondaryRow).toBeGreaterThanOrEqual(0);
      expect(primaryRow).toBeGreaterThanOrEqual(0);
      expect(secondaryRow).not.toBe(primaryRow);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("按钮行：默认激活项、左右循环、回车执行", async () => {
    const runs: string[] = [];
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <DialogShell
            title="按钮"
            buttons={[
              { id: "a", label: "甲" },
              { id: "b", label: "乙" },
              { id: "c", label: "丙" },
            ]}
            defaultButton="last"
            onButton={(button) => runs.push(button.id)}
          >
            <text>内容</text>
          </DialogShell>
        </ThemeProvider>
      ),
      { width: 80, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("丙"));
      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => runs.length === 1);
      expect(runs).toEqual(["c"]);
      setup.mockInput.pressArrow("right");
      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => runs.length === 2);
      expect(runs).toEqual(["c", "a"]);
      setup.mockInput.pressTab({ shift: true });
      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => runs.length === 3);
      expect(runs).toEqual(["c", "a", "c"]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("禁用按钮不触发", async () => {
    const runs: string[] = [];
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <DialogShell
            title="禁用"
            buttons={[{ id: "only", label: "唯一", disabled: true }]}
            onButton={(button) => runs.push(button.id)}
          >
            <text>内容</text>
          </DialogShell>
        </ThemeProvider>
      ),
      { width: 80, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("唯一"));
      setup.mockInput.pressEnter();
      await setup.renderOnce();
      expect(runs).toEqual([]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("遮罩：按下与松开都在遮罩才关闭；按下在框内不关闭", async () => {
    const stack = createDialogStack({ restoreDelayMs: 1 });
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <DialogStackProvider stack={stack}>
            <DialogShell title="遮罩探针" width={40}>
              <text>框内</text>
            </DialogShell>
          </DialogStackProvider>
        </ThemeProvider>
      ),
      { width: 80, height: 24 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("框内"));
      stack.open({ id: "probe", render: () => <text>占位</text> });
      // 在对话框内容区按下，在遮罩松开：不关闭。
      await setup.mockMouse.pressDown(30, 8);
      await setup.mockMouse.release(1, 1);
      await setup.renderOnce();
      expect(stack.isOpen()).toBe(true);
      // 遮罩内按下并松开：关闭。
      await setup.mockMouse.pressDown(1, 1);
      await setup.mockMouse.release(1, 1);
      await setup.waitForFrame(() => !stack.isOpen());
      expect(stack.isOpen()).toBe(false);
    } finally {
      setup.renderer.destroy();
      stack.dispose();
    }
  });

  test("遮罩：存在文本选择时只清除选择，不关闭", async () => {
    const stack = createDialogStack({ restoreDelayMs: 1 });
    let cleared = 0;
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <DialogStackProvider stack={stack}>
            <DialogShell
              title="选区"
              width={40}
              hasSelection={() => true}
              clearSelection={() => { cleared += 1; }}
            >
              <text>框内</text>
            </DialogShell>
          </DialogStackProvider>
        </ThemeProvider>
      ),
      { width: 80, height: 24 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("框内"));
      stack.open({ id: "probe", render: () => <text>占位</text> });
      await setup.mockMouse.click(1, 1);
      await setup.renderOnce();
      expect(cleared).toBe(1);
      expect(stack.isOpen()).toBe(true);
    } finally {
      setup.renderer.destroy();
      stack.dispose();
    }
  });
});
