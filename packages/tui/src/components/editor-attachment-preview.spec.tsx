import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "../theme-context";
import { EditorAttachmentPreview } from "./editor-attachment-preview";
import { makeImageAttachment } from "../attachments";
import { displayWidth } from "../display-width";

const attachments = Array.from({ length: 5 }, (_, index) =>
  makeImageAttachment("image/png", new Uint8Array([index]), index),
);

test("折叠条：点击第二个标签与 +N 定位", async () => {
  const selected: number[] = [];
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <EditorAttachmentPreview attachments={attachments} onSelect={(index) => selected.push(index)} />
      </ThemeProvider>
    ),
    { width: 100, height: 4 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("+2"));
    const rows = setup.captureCharFrame().split("\n");
    const rowIndex = rows.findIndex((row) => row.includes("+2"));
    const row = rows[rowIndex] ?? "";
    await setup.mockMouse.click(displayWidth(row.slice(0, row.indexOf("图2"))) + 1, rowIndex);
    await setup.renderOnce();
    expect(selected).toEqual([1]);
    await setup.mockMouse.click(displayWidth(row.slice(0, row.indexOf("+2"))) + 1, rowIndex);
    await setup.renderOnce();
    expect(selected).toEqual([1, 3]);
  } finally {
    setup.renderer.destroy();
  }
});

test("展开视图：逐行列出全部附件，点击行定位", async () => {
  const selected: number[] = [];
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <EditorAttachmentPreview
          attachments={attachments}
          expanded={true}
          selected={1}
          onSelect={(index) => selected.push(index)}
        />
      </ThemeProvider>
    ),
    { width: 100, height: 8 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("图5"));
    const rows = setup.captureCharFrame().split("\n");
    const fourth = rows.findIndex((row) => row.includes("图4"));
    await setup.mockMouse.click(2, fourth);
    await setup.renderOnce();
    expect(selected).toEqual([3]);
  } finally {
    setup.renderer.destroy();
  }
});
test("展开视图：上一张/下一张按选中项循环切换", async () => {
  const selected: number[] = [];
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <EditorAttachmentPreview
          attachments={attachments}
          expanded={true}
          selected={2}
          onSelect={(index) => selected.push(index)}
        />
      </ThemeProvider>
    ),
    { width: 100, height: 10 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("下一张"));
    const rows = setup.captureCharFrame().split("\n");
    const rowIndex = rows.findIndex((row) => row.includes("上一张"));
    const row = rows[rowIndex] ?? "";
    await setup.mockMouse.click(displayWidth(row.slice(0, row.indexOf("上一张"))) + 1, rowIndex);
    await setup.renderOnce();
    expect(selected).toEqual([1]);
    await setup.mockMouse.click(displayWidth(row.slice(0, row.indexOf("下一张"))) + 1, rowIndex);
    await setup.renderOnce();
    expect(selected).toEqual([1, 3]);
  } finally {
    setup.renderer.destroy();
  }
});