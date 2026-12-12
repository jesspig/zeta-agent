import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";
import { createSignal, type EventSource } from "./signal";

/**
 * 运行时键位接线验收：接入 agent source 后，控制键与 leader 序列仍到达应用级命令，
 * 同时输入区的编辑、提交、中断与对话框模态不受破坏。
 */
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

interface MountOptions {
  readonly withSource?: boolean;
  readonly onAbort?: () => void;
  readonly onSubmit?: (text: string) => void;
  readonly onExit?: () => void;
}

async function mount(options: MountOptions = {}) {
  const events = options.withSource === true ? source() : undefined;
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={events?.source}
        onPush={() => {}}
        onSubmit={(text) => options.onSubmit?.(text)}
        onAbort={options.onAbort}
        onExit={() => options.onExit?.()}
      />
    ),
    { width: 70, height: 16, exitOnCtrlC: false },
  );
  if (events !== undefined) {
    events.emit({ type: "message_start", message: { role: "assistant", content: "会话" } });
    events.emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } });
    await setup.waitForFrame((frame) => frame.includes("会话已建立"));
  } else {
    await setup.renderOnce();
  }
  return setup;
}

const ESCAPE = "\x1b";

test("接入 source 后 ctrl+p 到达命令面板", async () => {
  const setup = await mount({ withSource: true });
  try {
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    expect(setup.captureCharFrame()).toContain("命令面板");
  } finally {
    setup.renderer.destroy();
  }
});

test("接入 source 后 ctrl+g 打开确认框，Esc 关闭", async () => {
  const setup = await mount({ withSource: true });
  try {
    setup.mockInput.pressKey("g" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("确定退出"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("确定退出"));
  } finally {
    setup.renderer.destroy();
  }
});

test("接入 source 后 leader+h 到达应用级帮助命令", async () => {
  const setup = await mount({ withSource: true });
  try {
    setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("h" as never, {} as never);
    await setup.waitForFrame((frame) => frame.includes("快捷键"));
  } finally {
    setup.renderer.destroy();
  }
});

test("leader+q 在草稿非空时不退出，也不把末键写入输入框", async () => {
  let exited = 0;
  const setup = await mount({ onExit: () => { exited += 1; } });
  try {
    setup.mockInput.typeText("draft");
    await setup.waitForFrame((frame) => frame.includes("draft"));
    setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("q" as never, {} as never);
    await setup.renderOnce();
    expect(exited).toBe(0);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("draft");
    expect(frame).not.toContain("draftq");
  } finally {
    setup.renderer.destroy();
  }
});

test("输入框聚焦时编辑、提交与 Esc 中断照常", async () => {
  const submitted: string[] = [];
  let aborted = 0;
  const setup = await mount({ onSubmit: (text) => submitted.push(text), onAbort: () => { aborted += 1; } });
  try {
    setup.mockInput.typeText("hello");
    await setup.waitForFrame((frame) => frame.includes("hello"));
    setup.mockInput.pressKey("a" as never, { ctrl: true } as never);
    setup.mockInput.typeText("X");
    await setup.waitForFrame((frame) => frame.includes("Xhello"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    expect(submitted).toEqual(["Xhello"]);
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame(() => aborted === 1);
    expect(aborted).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("对话框打开时底层输入暂停，关闭后恢复", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("g" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("确定退出"));
    await setup.mockInput.typeText("abc");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("abc");
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("确定退出"));
    setup.mockInput.typeText("abc");
    await setup.waitForFrame((frame) => frame.includes("abc"));
  } finally {
    setup.renderer.destroy();
  }
});
test("双击 ctrl+c 在空输入时退出，有草稿时只清空", async () => {
  let exited = 0;
  const setup = await mount({ onExit: () => { exited += 1; } });
  try {
    setup.mockInput.typeText("draft");
    await setup.waitForFrame((frame) => frame.includes("draft"));
    setup.mockInput.pressCtrlC();
    await setup.waitForFrame((frame) => !frame.includes("draft"));
    expect(exited).toBe(0);
    setup.mockInput.pressCtrlC();
    await setup.renderOnce();
    expect(exited).toBe(0);
    setup.mockInput.pressCtrlC();
    await setup.waitForFrame(() => exited === 1);
    expect(exited).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("命令面板 Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("命令面板"));
  } finally {
    setup.renderer.destroy();
  }
});

test("接入 source 后 ctrl+f 打开查找，Esc 关闭且保留草稿", async () => {
  const setup = await mount({ withSource: true });
  try {
    setup.mockInput.typeText("草稿abc");
    await setup.waitForFrame((frame) => frame.includes("草稿abc"));
    setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("查找:"));
    setup.mockInput.typeText("hello");
    await setup.waitForFrame((frame) => frame.includes("查找: hello"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("查找:"));
    expect(setup.captureCharFrame()).toContain("草稿abc");
  } finally {
    setup.renderer.destroy();
  }
});

test("接入 source 后 /timeline 打开时间线，Esc 关闭", async () => {
  const setup = await mount({ withSource: true });
  try {
    setup.mockInput.typeText("/timeline");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("会话时间线"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("会话时间线"));
  } finally {
    setup.renderer.destroy();
  }
});

test("命令面板列出内核命令并可执行退出", async () => {
  let exited = 0;
  const setup = await mount({ onExit: () => { exited += 1; } });
  try {
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    setup.mockInput.typeText("app.exit");
    await setup.waitForFrame((frame) => frame.includes("app.exit"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => exited === 1);
    expect(exited).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("中断取回：未产出内容时提示词回到输入区", async () => {
  const events = source();
  const submitted: string[] = [];
  let aborted = 0;
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={events.source}
        onPush={() => {}}
        onSubmit={(text) => { submitted.push(text); }}
        onAbort={() => { aborted += 1; }}
        onExit={() => {}}
      />
    ),
    { width: 80, height: 24, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    events.emit({ type: "agent_start" });
    await setup.renderOnce();
    setup.mockInput.typeText("提示词abc");
    await setup.waitForFrame((frame) => frame.includes("提示词abc"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.renderOnce();
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => frame.includes("提示词abc"));
    expect(aborted).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("中断取回：模型已产出内容时只停止不回填", async () => {
  const events = source();
  const submitted: string[] = [];
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={events.source}
        onPush={() => {}}
        onSubmit={(text) => { submitted.push(text); }}
        onAbort={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 80, height: 24, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    events.emit({ type: "agent_start" });
    await setup.renderOnce();
    setup.mockInput.typeText("提示词xyz");
    await setup.waitForFrame((frame) => frame.includes("提示词xyz"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    events.emit({ type: "message_start", message: { role: "assistant", content: "回答" } });
    events.emit({ type: "message_end", message: { role: "assistant", content: "回答完成" } });
    await setup.waitForFrame((frame) => frame.includes("回答完成"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.renderOnce();
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("提示词xyz");
  } finally {
    setup.renderer.destroy();
  }
});

test("补全菜单打开时 ctrl+p/ctrl+n 移动候选而不打开命令面板", async () => {
  const setup = await mount();
  try {
    const initial = setup.captureCharFrame();
    setup.mockInput.typeText("/");
    await setup.waitForFrame((frame) => frame !== initial);
    const before = setup.captureCharFrame();
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.renderOnce();
    const moved = setup.captureCharFrame();
    expect(moved).not.toContain("搜索命令");
    expect(moved).not.toBe(before);
    setup.mockInput.pressKey("n" as never, { ctrl: true } as never);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toBe(moved);
  } finally {
    setup.renderer.destroy();
  }
});
