import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentEvent, AgentMessage } from "@zeta-agent/agent";
import { createSignal, type EventSource } from "../signal";
import { ThemeProvider } from "../theme-context";
import { OscProvider } from "../osc-context";
import type { OscReporter } from "../osc";
import { Transcript } from "./transcript";
import type { TranscriptActionsHandle } from "../transcript-commands";

function eventSource() {
  const signal = createSignal<AgentEvent | null>(null);
  const source: EventSource = {
    subscribe(listener) {
      return signal.subscribe((event) => {
        if (event !== null) listener(event);
      });
    },
  };
  return { source, emit: (event: AgentEvent) => signal.set(event) };
}

function longMessages(count = 40): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (let index = 0; index < count; index++) {
    messages.push({ role: "user", content: `问题-${index}` });
    messages.push({ role: "assistant", content: `回答-${index}` });
  }
  return messages;
}

function oscSpy() {
  const copied: string[] = [];
  const reporter: OscReporter = {
    reportProgress() {},
    reportStatus() {},
    markPrompt() {},
    copySelection(text) { copied.push(text); },
    link() {},
  };
  return { copied, reporter };
}

function rowOf(frame: string, marker: string): number {
  const index = frame.split("\n").findIndex((line) => line.includes(marker));
  if (index < 0) throw new Error(`帧中未找到: ${marker}\n${frame}`);
  return index;
}

function emptySource(): EventSource {
  const signal = createSignal<unknown>(null);
  return { subscribe: (listener) => signal.subscribe(() => {}) };
}

describe("T-26 滚动与跳转（真实帧）", () => {
  test("PageUp 离底并显示跳转最新提示，End 回底后提示消失", async () => {
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} initialMessages={longMessages()} />
        </ThemeProvider>
      ),
      { width: 60, height: 16 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("回答-39"));
      expect(setup.captureCharFrame()).not.toContain("跳转最新");
      setup.mockInput.pressKey("\x1b[5~");
      await setup.waitForFrame((frame) => frame.includes("跳转最新"));
      setup.mockInput.pressKey("\x1b[6~");
      await setup.waitForFrame((frame) => !frame.includes("跳转最新"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("滚轮与键盘走同一路径：上滚离底，点击跳转最新回底", async () => {
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} initialMessages={longMessages()} />
        </ThemeProvider>
      ),
      { width: 60, height: 16 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("回答-39"));
      await setup.mockMouse.scroll(10, 5, "up");
      await setup.waitForFrame((frame) => frame.includes("跳转最新"));
      const row = rowOf(setup.captureCharFrame(), "跳转最新");
      await setup.mockMouse.click(3, row);
      await setup.waitForFrame((frame) => !frame.includes("跳转最新"));
      expect(setup.captureCharFrame()).toContain("回答-39");
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("T-27 导航与分组（真实帧）", () => {
  test("Alt+End 跳到最近一条用户消息并顶部对齐", async () => {
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} initialMessages={longMessages()} />
        </ThemeProvider>
      ),
      { width: 60, height: 16 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("回答-39"));
      setup.mockInput.pressKey("\x1b[F", { meta: true } as never);
      await setup.waitForFrame((frame) => {
        const row = frame.split("\n").findIndex((line) => line.includes("问题-39"));
        return row >= 0 && row <= 2;
      });
      expect(rowOf(setup.captureCharFrame(), "问题-39")).toBeLessThanOrEqual(2);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("鼠标点击工具组头展开子工具", async () => {
    const { source, emit } = eventSource();
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={source} cwd="/repo" />
        </ThemeProvider>
      ),
      { width: 80, height: 20 },
    );
    try {
      await setup.renderOnce();
      emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "/probe/a.ts" } });
      emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", result: "alpha", isError: false, durationMs: 10 });
      emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "read", args: { path: "/probe/b.ts" } });
      emit({ type: "tool_execution_end", toolCallId: "c2", toolName: "read", result: "beta", isError: false, durationMs: 20 });
      await setup.waitForFrame((frame) => frame.includes("read ×2"));
      expect(setup.captureCharFrame()).not.toContain("/probe/a.ts");
      const row = rowOf(setup.captureCharFrame(), "read ×2");
      await setup.mockMouse.click(5, row);
      await setup.waitForFrame((frame) => frame.includes("/probe/a.ts"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("点击用户消息打开操作菜单，Escape 关闭", async () => {
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} initialMessages={[{ role: "user", content: "菜单探针" }]} />
        </ThemeProvider>
      ),
      { width: 60, height: 16 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("菜单探针"));
      const row = rowOf(setup.captureCharFrame(), "菜单探针");
      await setup.mockMouse.click(5, row);
      await setup.waitForFrame((frame) => frame.includes("消息操作") && frame.includes("跳到该消息"));
      setup.mockInput.pressEscape();
      await Bun.sleep(80);
      await setup.waitForFrame((frame) => !frame.includes("消息操作"));
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("T-28 查找（真实帧）", () => {
  test("查找范围不含思考；大小写变化保持当前项；无匹配显式提示", async () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "Alpha 提问" },
      { role: "assistant", content: "Alpha 回答", thinking: "隐藏思考标记" },
    ];
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} initialMessages={messages} />
        </ThemeProvider>
      ),
      { width: 70, height: 16 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("Alpha 回答"));
      setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => frame.includes("查找:"));
      setup.mockInput.typeText("隐藏思考标记");
      await setup.waitForFrame((frame) => frame.includes("无匹配"));
      setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => !frame.includes("查找:"));
      setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => frame.includes("查找:"));
      setup.mockInput.typeText("alpha");
      await setup.waitForFrame((frame) => frame.includes("1/2"));
      setup.mockInput.typeText("x");
      setup.mockInput.pressBackspace();
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain("1/2");
      setup.mockInput.pressEscape();
      await Bun.sleep(80);
      await setup.waitForFrame((frame) => !frame.includes("查找:"));
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("T-29 消息操作与时间线（真实帧）", () => {
  test("复制当前消息到剪贴板，撤销显示回退横幅，重做清除", async () => {
    const spy = oscSpy();
    let handle: TranscriptActionsHandle | undefined;
    const messages: AgentMessage[] = [
      { role: "user", content: "第一问" },
      { role: "assistant", content: "第一答" },
      { role: "user", content: "第二问" },
      { role: "assistant", content: "第二答" },
    ];
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <OscProvider reporter={spy.reporter}>
            <Transcript source={emptySource()} initialMessages={messages} onReady={(h) => { handle = h; }} onRestorePrompt={() => {}} />
          </OscProvider>
        </ThemeProvider>
      ),
      { width: 70, height: 16 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("第二答"));
      handle!.copy();
      await setup.waitForFrame(() => spy.copied.length === 1);
      expect(spy.copied).toEqual(["第二答"]);
      handle!.undo();
      await setup.waitForFrame((frame) => frame.includes("已回退"));
      expect(setup.captureCharFrame()).toContain("第二问");
      handle!.redo();
      await setup.waitForFrame((frame) => !frame.includes("已回退"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("时间线对话框最新在前，搜索过滤，确认后跳转并关闭", async () => {
    let handle: TranscriptActionsHandle | undefined;
    const messages: AgentMessage[] = [
      { role: "user", content: "最早问题" },
      { role: "assistant", content: "答一" },
      { role: "user", content: "中间问题" },
      { role: "assistant", content: "答二" },
      { role: "user", content: "最新问题" },
    ];
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} initialMessages={messages} onReady={(h) => { handle = h; }} />
        </ThemeProvider>
      ),
      { width: 80, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("最新问题"));
      handle!.openTimeline();
      await setup.waitForFrame((frame) => frame.includes("会话时间线"));
      const frame = setup.captureCharFrame();
      const dialog = frame.split("\n").map((line) => line.trimStart()).filter((line) => line.startsWith("│") || line.startsWith("┌") || line.startsWith("└")).join("\n");
      expect(rowOf(dialog, "最新问题")).toBeLessThan(rowOf(dialog, "中间问题"));
      expect(rowOf(dialog, "中间问题")).toBeLessThan(rowOf(dialog, "最早问题"));
      setup.mockInput.typeText("最早");
      await setup.waitForFrame((frame) => frame.includes("搜索: 最早") && !frame.includes("最新问题"));
      setup.mockInput.pressEnter();
      await setup.waitForFrame((frame) => !frame.includes("会话时间线") && frame.includes("最早问题"));
      expect(rowOf(setup.captureCharFrame(), "最早问题")).toBeLessThanOrEqual(2);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("时间线空会话无用户消息时显示无匹配并可关闭", async () => {
    let handle: TranscriptActionsHandle | undefined;
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <Transcript source={emptySource()} onReady={(h) => { handle = h; }} />
        </ThemeProvider>
      ),
      { width: 70, height: 16 },
    );
    try {
      await setup.renderOnce();
      handle!.openTimeline();
      await setup.waitForFrame((frame) => frame.includes("会话时间线") && frame.includes("无匹配消息"));
      setup.mockInput.pressEscape();
      await Bun.sleep(80);
      await setup.waitForFrame((frame) => !frame.includes("会话时间线"));
    } finally {
      setup.renderer.destroy();
    }
  });
});
