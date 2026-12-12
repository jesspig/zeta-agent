import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";
import { createSignal, type EventSource } from "./signal";

/** 短暂提示运行时验收（AC-10）：提交错误进入 Toast 表面并可见。 */
function source(): { source: EventSource; emit: (event: unknown) => void } {
  const signal = createSignal<unknown>(null);
  return {
    source: {
      subscribe(listener) {
        return signal.subscribe((event) => {
          if (event !== null) listener(event as never);
        });
      },
    },
    emit: (event) => signal.set(event),
  };
}

test("提交错误以短暂提示显示", async () => {
  const events = source();
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} source={events.source} onPush={() => {}} onExit={() => {}} />,
    { width: 80, height: 24, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    events.emit({ type: "message_start", message: { role: "assistant", content: "会话" } });
    events.emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } });
    await setup.waitForFrame((frame) => frame.includes("会话已建立"));
    setup.mockInput.typeText("!echo hi");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Shell 命令未接线"));
    expect(setup.captureCharFrame()).toContain("Shell 命令未接线");
  } finally {
    setup.renderer.destroy();
  }
});