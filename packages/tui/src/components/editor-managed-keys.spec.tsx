import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaEditor, type EditorHandle } from "./editor";

function mount(options: { readonly width?: number; readonly height?: number } = {}) {
  let handle: EditorHandle | undefined;
  const renders = testRender(
    () => <ZetaEditor onSubmit={() => {}} onHandle={(value) => { handle = value; }} />,
    { width: options.width ?? 56, height: options.height ?? 8, kittyKeyboard: true },
  );
  return renders.then((setup) => ({ setup, handle: () => handle }));
}

describe("T-21 托管编辑键（真实 textarea）", () => {
  test("行首/行尾与删除到行尾：Ctrl+A 后 Ctrl+K 清空整行", async () => {
    const { setup } = await mount();
    try {
      setup.mockInput.typeText("line-content");
      await setup.waitForFrame((frame) => frame.includes("line-content"));
      setup.mockInput.pressKey("a" as never, { ctrl: true } as never);
      setup.mockInput.pressKey("k" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => !frame.includes("line-content"));
      expect(setup.captureCharFrame()).not.toContain("line-content");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("按词删除：Ctrl+W 删除光标前一个词", async () => {
    const { setup } = await mount();
    try {
      setup.mockInput.typeText("one two");
      await setup.waitForFrame((frame) => frame.includes("one two"));
      setup.mockInput.pressKey("w" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => frame.includes("one") && !frame.includes("two"));
      expect(setup.captureCharFrame()).toContain("one");
      expect(setup.captureCharFrame()).not.toContain("two");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("撤销与重做：Ctrl+- 撤销插入，Ctrl+. 重做", async () => {
    const { setup } = await mount();
    try {
      setup.mockInput.typeText("abc");
      await setup.waitForFrame((frame) => frame.includes("abc"));
      setup.mockInput.pressKey("-" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => !frame.includes("abc"));
      expect(setup.captureCharFrame()).not.toContain("abc");
      setup.mockInput.pressKey("." as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => frame.includes("abc"));
      expect(setup.captureCharFrame()).toContain("abc");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("选择到缓冲区首并删除：Shift+Home 选中全文，退格清空", async () => {
    const { setup } = await mount();
    try {
      setup.mockInput.typeText("select-all-probe");
      await setup.waitForFrame((frame) => frame.includes("select-all-probe"));
      setup.mockInput.pressKey("\x1B[H" as never, { shift: true } as never);
      setup.mockInput.pressBackspace();
      await setup.waitForFrame((frame) => !frame.includes("select-all-probe"));
      expect(setup.captureCharFrame()).not.toContain("select-all-probe");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("CJK：退格按字素删除，宽字符整体移除", async () => {
    const { setup } = await mount();
    try {
      setup.mockInput.typeText("你好世界");
      await setup.waitForFrame((frame) => frame.includes("你好世界"));
      setup.mockInput.pressBackspace();
      await setup.waitForFrame((frame) => frame.includes("你好世") && !frame.includes("界"));
      expect(setup.captureCharFrame()).toContain("你好世");
      setup.mockInput.pressBackspace();
      await setup.waitForFrame((frame) => frame.includes("你好") && !frame.includes("世"));
      expect(setup.captureCharFrame()).toContain("你好");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("emoji 组合序列经粘贴进入后按整体删除", async () => {
    const { setup } = await mount();
    try {
      await setup.mockInput.pasteBracketedText("a👍🏽");
      await setup.waitForFrame((frame) => frame.includes("a"));
      setup.mockInput.pressBackspace();
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain("a");
      expect(setup.captureCharFrame()).not.toContain("👍");
    } finally {
      setup.renderer.destroy();
    }
  });
});
