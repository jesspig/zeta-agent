import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";
import { createSignal, type EventSource } from "./signal";

/**
 * 压缩条目验收（AC-07，规格 P-04/P-05）：宿主推送压缩事件后，
 * 转录按阶段显示运行中与完成摘要，完成后不再显示运行态。
 */
test("压缩事件按阶段显示运行中与完成摘要", async () => {
  const signal = createSignal<unknown>(null);
  const source: EventSource = {
    subscribe: (listener) =>
      signal.subscribe((event) => {
        if (event !== null) listener(event as never);
      }),
  };
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} source={source} onPush={() => {}} onSubmit={() => {}} onExit={() => {}} />,
    { width: 80, height: 20, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("开局");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    signal.set({ type: "compaction", id: "c1", phase: "running" });
    await setup.waitForFrame((frame) => frame.includes("正在压缩上下文"));
    signal.set({ type: "compaction", id: "c1", phase: "done", summary: "摘要乙" });
    await setup.waitForFrame((frame) => frame.includes("已压缩上下文：摘要乙"));
    expect(setup.captureCharFrame()).not.toContain("正在压缩上下文");
  } finally {
    setup.renderer.destroy();
  }
});