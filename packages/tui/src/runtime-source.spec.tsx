import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentEvent } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";

type Listener = (event: AgentEvent) => void;

function fakeSource() {
  const listeners = new Set<Listener>();
  return {
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(event: AgentEvent) {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

test("ZetaApp 在提供 source 时正确解包 Show accessor 并渲染富消息列表", async () => {
  const source = fakeSource();
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={source}
        onPush={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 50, height: 12 },
  );
  try {
    // FR-01：空会话为首页路由；发出首条消息事件后切入会话页并渲染富消息列表。
    const user = { role: "user" as const, content: "解包探针提问" };
    const assistant = { role: "assistant" as const, content: "解包探针回复" };
    source.emit({ type: "agent_start" });
    source.emit({ type: "message_start", message: user });
    source.emit({ type: "message_end", message: user });
    source.emit({ type: "message_start", message: assistant });
    source.emit({ type: "message_end", message: assistant });
    source.emit({ type: "agent_end", messages: [user, assistant] });
    await setup.waitForFrame((frame) => frame.includes("解包探针回复"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("解包探针回复");
    expect(frame).not.toContain("subscribe is not a function");
  } finally {
    setup.renderer.destroy();
  }
});
