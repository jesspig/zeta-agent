import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "../theme-context";
import { Transcript } from "./transcript";
import { createSignal, type EventSource } from "../signal";
import type { AgentEvent } from "@zeta-agent/agent";

function eventSource() {
  const s = createSignal<AgentEvent | null>(null);
  const source: EventSource = {
    subscribe(listener) {
      return s.subscribe((e) => {
        if (e) listener(e);
      });
    },
  };
  return { source, emit: (event: AgentEvent) => s.set(event) };
}

test("工具组行：折叠显示摘要头，Ctrl+O 展开子工具卡片", async () => {
  const { source, emit } = eventSource();
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <Transcript source={source} />
      </ThemeProvider>
    ),
    { width: 90, height: 24 },
  );
  try {
    await setup.renderOnce();
    emit({ type: "message_start", message: { role: "assistant", content: "我来处理" } });
    emit({ type: "message_end", message: { role: "assistant", content: "我来处理" } });
    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "/probe/a.ts" } });
    emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", result: "alpha-result", isError: false, durationMs: 1200 });
    emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "read", args: { path: "/probe/b.ts" } });
    emit({ type: "tool_execution_end", toolCallId: "c2", toolName: "read", result: "beta-result", isError: false, durationMs: 800 });
    emit({ type: "tool_execution_start", toolCallId: "c3", toolName: "bash", args: { command: "probe-cmd" } });
    emit({ type: "tool_execution_end", toolCallId: "c3", toolName: "bash", result: "boom", isError: true, durationMs: 300 });
    await setup.waitForFrame((frame) => frame.includes("read ×2 · bash ×1（3 项）"));
    const collapsed = setup.captureCharFrame();
    expect(collapsed).toContain("2.3s");
    expect(collapsed).not.toContain("/probe/a.ts");
    setup.mockInput.pressKey("o" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("/probe/a.ts"));
    expect(setup.captureCharFrame()).toContain("alpha-result");
  } finally {
    setup.renderer.destroy();
  }
});

test("推理最小模式：默认只显示摘要首行，Ctrl+T 展开正文", async () => {
  const { source, emit } = eventSource();
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <Transcript source={source} />
      </ThemeProvider>
    ),
    { width: 80, height: 16 },
  );
  try {
    await setup.renderOnce();
    emit({
      type: "message_end",
      message: { role: "assistant", content: "答案", thinking: "摘要首行\n正文第二行细节" },
    });
    await setup.waitForFrame((frame) => frame.includes("摘要首行"));
    expect(setup.captureCharFrame()).not.toContain("正文第二行细节");
    setup.mockInput.pressKey("t" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("正文第二行细节"));
    setup.mockInput.pressKey("t" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("摘要首行") && !frame.includes("正文第二行细节"));
  } finally {
    setup.renderer.destroy();
  }
});
