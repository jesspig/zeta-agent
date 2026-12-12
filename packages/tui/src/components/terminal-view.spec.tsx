import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "../theme-context";
import { TerminalView, terminalInputFor, type TerminalSession } from "./terminal-view";

function fakeSession(initial = ""): { session: TerminalSession; written: string[]; resized: Array<[number, number]> } {
  const written: string[] = [];
  const resized: Array<[number, number]> = [];
  return {
    written,
    resized,
    session: {
      output: () => initial,
      write: (data) => { written.push(data); },
      resize: (cols, rows) => { resized.push([cols, rows]); },
      close: () => {},
    },
  };
}

test("只渲染末尾行并按宽度截断", async () => {
  const { session } = fakeSession(Array.from({ length: 10 }, (_, index) => `行-${index}`).join("\n"));
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <TerminalView session={session} width={6} height={3} />
      </ThemeProvider>
    ),
    { width: 6, height: 3 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("行-9"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("行-7");
    expect(frame).not.toContain("行-6");
  } finally {
    setup.renderer.destroy();
  }
});

test("按面板尺寸调用 resize", async () => {
  const { session, resized } = fakeSession("ok");
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <TerminalView session={session} width={20} height={4} />
      </ThemeProvider>
    ),
    { width: 20, height: 4 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("ok"));
    expect(resized).toContainEqual([20, 4]);
  } finally {
    setup.renderer.destroy();
  }
});

test("聚焦时转发按键，未聚焦时不转发", async () => {
  const focused = fakeSession("");
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <TerminalView session={focused.session} focused={true} width={40} height={3} />
      </ThemeProvider>
    ),
    { width: 40, height: 3 },
  );
  try {
    await setup.renderOnce();
    await setup.mockInput.typeText("ls");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(focused.written).toEqual(["l", "s", "\r"]);
  } finally {
    setup.renderer.destroy();
  }
  const unfocused = fakeSession("");
  const second = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <TerminalView session={unfocused.session} width={40} height={3} />
      </ThemeProvider>
    ),
    { width: 40, height: 3 },
  );
  try {
    await second.renderOnce();
    await second.mockInput.typeText("ls");
    await second.renderOnce();
    expect(unfocused.written).toEqual([]);
  } finally {
    second.renderer.destroy();
  }
});

test("按键到终端字节的映射", () => {
  expect(terminalInputFor({ name: "c", ctrl: true })).toBe("\u0003");
  expect(terminalInputFor({ name: "up" })).toBe("\u001b[A");
  expect(terminalInputFor({ name: "return" })).toBe("\r");
  expect(terminalInputFor({ name: "a" })).toBe("a");
  expect(terminalInputFor({ name: "f1" })).toBeUndefined();
});