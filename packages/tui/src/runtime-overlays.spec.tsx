import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

const noop = (): void => {};

function renderApp(onExit: () => void = noop) {
  return testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onExit={onExit} />,
    { width: 80, height: 20 },
  );
}

test("覆盖层打开时 ctrl+d 仍退出应用", async () => {
  let exited = 0;
  const setup = await renderApp(() => { exited += 1; });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.waitForFrame((frame) => frame.includes("确定退出"));
    setup.mockInput.pressKey("d", { ctrl: true });
    await setup.waitFor(() => exited === 1);
    expect(exited).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("连接对话框吞下普通按键时 leader+q 仍退出应用", async () => {
  let exited = 0;
  const setup = await renderApp(() => { exited += 1; });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("l", { ctrl: true });
    await setup.waitForFrame((frame) => frame.includes("未配置 API"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Base URL"));
    setup.mockInput.pressKey("x", { ctrl: true });
    setup.mockInput.pressKey("q");
    await setup.waitFor(() => exited === 1);
    expect(exited).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("对话框打开时底层输入暂停，关闭后恢复", async () => {
  const setup = await renderApp();
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.waitForFrame((frame) => frame.includes("确定退出"));
    await setup.mockInput.typeText("abc");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("abc");
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame((frame) => !frame.includes("确定退出"));
    await setup.mockInput.typeText("abc");
    await setup.waitForFrame((frame) => frame.includes("abc"));
  } finally {
    setup.renderer.destroy();
  }
});

test("快速反复开关确认框不残留", async () => {
  const setup = await renderApp();
  try {
    await setup.renderOnce();
    for (let index = 0; index < 10; index += 1) {
      setup.mockInput.pressKey("g", { ctrl: true });
      await setup.renderOnce();
      setup.mockInput.pressKey("g", { ctrl: true });
      await setup.renderOnce();
    }
    await setup.waitForFrame((frame) => !frame.includes("确定退出"));
    setup.mockInput.typeText("after");
    await setup.waitForFrame((frame) => frame.includes("after"));
  } finally {
    setup.renderer.destroy();
  }
});

test("从空模型选择器进入连接对话框时不被旧覆盖层的关闭回调关掉", async () => {
  const setup = await renderApp();
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("l", { ctrl: true });
    await setup.waitForFrame((frame) => frame.includes("未配置 API"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Base URL"));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("连接 API");
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame((frame) => !frame.includes("Base URL"));
  } finally {
    setup.renderer.destroy();
  }
});
