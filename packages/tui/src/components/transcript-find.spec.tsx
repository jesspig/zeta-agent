import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentMessage } from "@zeta-agent/agent";
import { ThemeProvider } from "../theme-context";
import { Transcript } from "./transcript";
import { ZetaApp } from "../runtime";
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

function longMessages(): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (let i = 0; i < 30; i++) {
    messages.push({ role: "user", content: `问题-${i}` });
    messages.push({
      role: "assistant",
      content: i === 3 ? "回答-3 共同标记甲" : i === 25 ? "回答-25 共同标记乙" : `回答-${i}`,
    });
  }
  return messages;
}

test("查找：Ctrl+F 输入查询自动跳第一命中，Enter 循环到下一命中", async () => {
  const { source, emit } = eventSource();
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <Transcript source={source} initialMessages={longMessages()} />
      </ThemeProvider>
    ),
    { width: 60, height: 16 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("回答-29"));
    setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("查找:"));
    setup.mockInput.typeText("共同标记");
    await setup.waitForFrame((frame) => frame.includes("共同标记甲"));
    const first = setup.captureCharFrame();
    expect(first).not.toContain("共同标记乙");
    expect(first).not.toContain("回答-29");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("共同标记乙"));
    expect(setup.captureCharFrame()).not.toContain("共同标记甲");
    void emit;
  } finally {
    setup.renderer.destroy();
  }
});

test("跳转：Ctrl+Home 回首条，Ctrl+End 到末条，新消息不抢已跳转视口", async () => {
  const { source, emit } = eventSource();
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <Transcript source={source} initialMessages={longMessages()} />
      </ThemeProvider>
    ),
    { width: 60, height: 16 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("回答-29"));
    setup.mockInput.pressKey("HOME" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("问题-0"));
    setup.mockInput.pressKey("END" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("回答-29"));
    setup.mockInput.pressKey("HOME" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("问题-0"));
    emit({ type: "message_start", message: { role: "assistant", content: "尾部新消息XYZ" } });
    emit({ type: "message_end", message: { role: "assistant", content: "尾部新消息XYZ" } });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("问题-0");
    expect(frame).not.toContain("尾部新消息XYZ");
  } finally {
    setup.renderer.destroy();
  }
});

test("查找输入不漏入编辑器", async () => {
  const { source, emit } = eventSource();
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={source}
        onPush={() => {}}
        onSubmit={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    const user = { role: "user" as const, content: "草稿探针提问" };
    const assistant = { role: "assistant" as const, content: "草稿探针回复" };
    emit({ type: "message_start", message: user });
    emit({ type: "message_end", message: user });
    emit({ type: "message_start", message: assistant });
    emit({ type: "message_end", message: assistant });
    await setup.waitForFrame((frame) => frame.includes("草稿探针回复"));
    setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("查找:"));
    setup.mockInput.typeText("zzzqqq");
    await setup.waitForFrame((frame) => frame.includes("查找: zzzqqq"));
    const occurrences = setup.captureCharFrame().split("zzzqqq").length - 1;
    expect(occurrences).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});
