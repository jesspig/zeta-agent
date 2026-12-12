import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

/**
 * 模态键位验收：对话框打开时压入 dialog 命位模式，基础键位层失效，
 * 对话框自己的键位（列表导航、搜索、关闭）与全局层（确认框回车、ctrl+c）不受影响；
 * 关闭后基础键位恢复。
 */
interface MountOptions {
  readonly onExit?: () => void;
}

function mount(options: MountOptions = {}) {
  return testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        models={["alpha", "beta", "gamma"]}
        onPush={() => {}}
        onExit={() => options.onExit?.()}
      />
    ),
    { width: 80, height: 24, exitOnCtrlC: false },
  );
}

const ESCAPE = "\x1b";

test("命令面板内方向键移动选择", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    const before = setup.captureCharFrame();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toBe(before);
  } finally {
    setup.renderer.destroy();
  }
});

test("命令面板搜索框接收字符", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    setup.mockInput.typeText("model");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("> model");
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

test("模型选择器内方向键移动选择，Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("l" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("选择模型"));
    const before = setup.captureCharFrame();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toBe(before);
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("选择模型"));
  } finally {
    setup.renderer.destroy();
  }
});

test("帮助覆盖层 Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("?");
    await setup.waitForFrame((frame) => frame.includes("快捷键"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("快捷键"));
  } finally {
    setup.renderer.destroy();
  }
});

test("确认框 Enter 退出", async () => {
  let exited = 0;
  const setup = await mount({ onExit: () => { exited += 1; } });
  try {
    setup.mockInput.pressKey("g" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("确定退出"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => exited === 1);
    expect(exited).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("确认框 Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.pressKey("g" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("确定退出"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("确定退出"));
  } finally {
    setup.renderer.destroy();
  }
});

test("设置选择器 Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.typeText("/settings");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("编辑器"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("编辑器"));
  } finally {
    setup.renderer.destroy();
  }
});

test("连接对话框 Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.typeText("/connect");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("连接 API"));
    await setup.mockInput.pressKeys([ESCAPE], 30);
    await setup.waitForFrame((frame) => !frame.includes("连接 API"));
  } finally {
    setup.renderer.destroy();
  }
});
