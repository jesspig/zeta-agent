import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";
import type { TerminalSession } from "./components/terminal-view";
import { displayWidth } from "./display-width";

/**
 * 终端面板验收（AC-11 / T-35）：宿主注入终端会话，/terminal 打开右栏，
 * 聚焦终端后按键转发给会话，输入区不再接收。
 */
interface FakeSession extends TerminalSession {
  readonly written: string[];
  readonly resized: Array<[number, number]>;
  readonly closed: () => number;
}

function fakeSession(outputText: string): FakeSession {
  const written: string[] = [];
  const resized: Array<[number, number]> = [];
  let closed = 0;
  return {
    written,
    resized,
    closed: () => closed,
    output: () => outputText,
    write: (data) => { written.push(data); },
    resize: (cols, rows) => { resized.push([cols, rows]); },
    close: () => { closed += 1; },
  };
}

test("/terminal 打开终端面板，聚焦后按键转发给会话且不进入输入区", async () => {
  const session = fakeSession("shell-ready");
  let exited = 0;
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} terminalSession={session} onPush={() => {}} onExit={() => { exited += 1; }} />,
    { width: 100, height: 24, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/terminal");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("shell-ready"));
    await setup.mockMouse.click(85, 3);
    await setup.renderOnce();
    await setup.mockInput.typeText("ls");
    await setup.renderOnce();
    expect(session.written).toEqual(["l", "s"]);
    expect(setup.captureCharFrame()).not.toContain("ls");
    // 终端聚焦时 ctrl+c 属于终端程序，不触发应用退出。
    setup.mockInput.pressCtrlC();
    await setup.renderOnce();
    expect(session.written).toEqual(["l", "s", "\u0003"]);
    expect(exited).toBe(0);
  } finally {
    setup.renderer.destroy();
  }
});
test("关闭终端面板后视图消失，输入区恢复", async () => {
  const session = fakeSession("shell-ready");
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} terminalSession={session} onPush={() => {}} onExit={() => {}} />,
    { width: 100, height: 24, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/terminal");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("shell-ready"));
    const rows = setup.captureCharFrame().split("\n");
    const headerRow = rows.findIndex((row) => row.includes("终端") && row.includes("×"));
    expect(headerRow).toBeGreaterThanOrEqual(0);
    const header = rows[headerRow] ?? "";
    const closeColumn = displayWidth(header.slice(0, header.indexOf("×")));
    await setup.mockMouse.click(closeColumn, headerRow);
    await setup.waitForFrame((frame) => !frame.includes("shell-ready"));
    await setup.mockInput.typeText("ok");
    await setup.waitForFrame((frame) => frame.includes("ok"));
  } finally {
    setup.renderer.destroy();
  }
});
test("全屏切换：点击 [全屏] 显示 [并排]，再点返回", async () => {
  const session = fakeSession("shell-ready");
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} terminalSession={session} onPush={() => {}} onExit={() => {}} />,
    { width: 120, height: 30, exitOnCtrlC: false },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/terminal");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("shell-ready"));
    const clickLabel = async (label: string): Promise<void> => {
      const rows = setup.captureCharFrame().split("\n");
      // 只点面板头那一行，避免命中页脚提示。
      const rowIndex = rows.findIndex((row) => row.includes(label) && row.includes("终端"));
      const row = rows[rowIndex] ?? "";
      await setup.mockMouse.click(displayWidth(row.slice(0, row.indexOf(label))) + 1, rowIndex);
    };
    await clickLabel("[全屏]");
    await setup.waitForFrame((frame) => frame.includes("[并排]"));
    await clickLabel("[并排]");
    await setup.waitForFrame((frame) => frame.includes("[全屏]"));
  } finally {
    setup.renderer.destroy();
  }
});