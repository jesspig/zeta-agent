import { test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentEvent } from "@zeta-agent/agent";
import { createSignal, type EventSource } from "../signal";
import { ZetaApp } from "../runtime";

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

async function seed(emit: (event: AgentEvent) => void): Promise<void> {
  for (const message of [
    { role: "user" as const, content: "问题一" },
    { role: "assistant" as const, content: "回答一" },
    { role: "user" as const, content: "问题二" },
    { role: "assistant" as const, content: "回答二" },
  ]) {
    emit({ type: "message_start", message });
    emit({ type: "message_end", message });
  }
}

/** 每个用例一个全新应用：覆盖层打开后的焦点暂停由焦点域任务负责，不在这里重复驱动。 */
async function renderApp() {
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
    { width: 70, height: 18 },
  );
  await setup.renderOnce();
  await seed(emit);
  await setup.waitForFrame((frame) => frame.includes("回答二"));
  return setup;
}

async function leader(setup: Awaited<ReturnType<typeof renderApp>>, key: string): Promise<void> {
  setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
  setup.mockInput.pressKey(key as never);
}

test("应用根把 leader+g 分发给转录时间线", async () => {
  const setup = await renderApp();
  try {
    await leader(setup, "g");
    await setup.waitForFrame((frame) => frame.includes("会话时间线"));
  } finally {
    setup.renderer.destroy();
  }
});

test("应用根把 leader+y 分发给消息复制", async () => {
  const setup = await renderApp();
  try {
    await leader(setup, "y");
    await setup.waitForFrame((frame) => frame.includes("已复制"));
  } finally {
    setup.renderer.destroy();
  }
});

test("应用根把 leader+u 分发给消息撤销", async () => {
  const setup = await renderApp();
  try {
    await leader(setup, "u");
    await setup.waitForFrame((frame) => frame.includes("已回退"));
  } finally {
    setup.renderer.destroy();
  }
});

test("应用根把 leader+f 分发给转录内查找", async () => {
  const setup = await renderApp();
  try {
    await leader(setup, "f");
    await setup.waitForFrame((frame) => frame.includes("查找:"));
  } finally {
    setup.renderer.destroy();
  }
});
