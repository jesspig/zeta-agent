import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentEvent } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";
import { createSignal, type EventSource } from "./signal";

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

type PushFn = (message: { readonly role: string; readonly content: unknown }) => void;

test("首页通知：启动期通知显示在首页英雄区，进入会话后不再出现在对话记录", async () => {
  const { source, emit } = eventSource();
  let push: PushFn | undefined;
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={source}
        cwd="/probe/workspace"
        model="probe-model"
        onPush={(sink) => {
          push = sink;
        }}
        onSubmit={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 110, height: 28 },
  );
  try {
    await setup.renderOnce();
    push?.({ role: "notice", content: "连接完成探针" });
    await setup.waitForFrame((frame) => frame.includes("连接完成探针"));
    // 首页页脚显示工作目录而不是重复模型名；模型只在元信息行出现一次。
    const homeFrame = setup.captureCharFrame();
    expect(homeFrame).toContain("/probe/workspace");
    expect(homeFrame.split("probe-model").length - 1).toBe(1);
    emit({ type: "message_start", message: { role: "user", content: "首问探针" } });
    emit({ type: "message_end", message: { role: "user", content: "首问探针" } });
    await setup.waitForFrame((frame) => frame.includes("首问探针"));
    expect(setup.captureCharFrame()).not.toContain("连接完成探针");
    push?.({ role: "notice", content: "会话中通知探针" });
    await setup.waitForFrame((frame) => frame.includes("会话中通知探针"));
  } finally {
    setup.renderer.destroy();
  }
});
