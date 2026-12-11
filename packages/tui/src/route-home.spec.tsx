import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";
import { createSignal, type EventSource } from "./signal";
import type { AgentEvent } from "@zeta-agent/agent";

function sourceWithEvents(events: readonly AgentEvent[]): { source: EventSource; emitAll: () => void } {
  const s = createSignal<AgentEvent | null>(null);
  const source: EventSource = {
    subscribe(listener) {
      const off = s.subscribe((e) => {
        if (e) listener(e);
      });
      return off;
    },
  };
  return {
    source,
    emitAll: () => {
      for (const e of events) s.set(e);
    },
  };
}

const noop = () => {};

test("路由帧：空会话显示首页英雄区与编辑器", async () => {
  const setup = await testRender(
    () => (
      <ZetaApp title="zeta-home-probe" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />
    ),
    { width: 100, height: 30 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("zeta-home-probe");
    expect(frame).toContain("输入消息");
  } finally {
    setup.renderer.destroy();
  }
});

test("路由帧：首页页脚宽分档显隐", async () => {
  const wide = await testRender(
    () => <ZetaApp title="zeta-home-wide" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 100, height: 30 },
  );
  try {
    await wide.renderOnce();
    const frame = wide.captureCharFrame();
    expect(frame).toContain("本地会话");
    expect(frame).toContain("zeta-home-wide");
  } finally {
    wide.renderer.destroy();
  }
  const narrow = await testRender(
    () => <ZetaApp title="zeta-home-irrelevant" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 30, height: 30 },
  );
  try {
    await narrow.renderOnce();
    const frame = narrow.captureCharFrame();
    expect(frame).not.toContain("本地会话");
  } finally {
    narrow.renderer.destroy();
  }
});

test("路由帧：首页字标与输入框成组居中（不在屏幕最底部）", async () => {
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 100, height: 30 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("输入消息"));
    const rows = setup.captureCharFrame().split("\n");
    const logoRow = rows.findIndex((line) => line.includes("█"));
    const editorRow = rows.findIndex((line) => line.includes("输入消息"));
    expect(logoRow).toBeGreaterThanOrEqual(0);
    expect(editorRow).toBeGreaterThan(logoRow);
    expect(editorRow).toBeLessThan(24);
  } finally {
    setup.renderer.destroy();
  }
});

test("路由帧：事件到达后切入会话页", async () => {
  const user = { role: "user" as const, content: "路由探针消息" };
  const assistant = { role: "assistant" as const, content: "路由探针回复" };
  const { source, emitAll } = sourceWithEvents([
    { type: "agent_start" },
    { type: "message_start", message: user },
    { type: "message_end", message: user },
    { type: "message_start", message: assistant },
    { type: "message_end", message: assistant },
    { type: "agent_end", messages: [user, assistant] },
  ]);
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} source={source} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 100, height: 30 },
  );
  try {
    await setup.renderOnce();
    emitAll();
    await setup.waitForFrame((frame) => frame.includes("路由探针回复") && frame.includes("ctx"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("路由探针回复");
    expect(frame).toContain("ctx");
  } finally {
    setup.renderer.destroy();
  }
});

test("路由帧：初始消息非空直接进入会话页", async () => {
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[{ role: "user", content: "初始探针内容" }]}
        onPush={noop}
        onSubmit={noop}
        onExit={noop}
      />
    ),
    { width: 100, height: 30 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("初始探针内容");
  } finally {
    setup.renderer.destroy();
  }
});
