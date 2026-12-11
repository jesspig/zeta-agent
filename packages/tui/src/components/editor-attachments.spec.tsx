import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaEditor, type EditorHandle, type PromptPart } from "./editor";

test("附件筹码：登记图片后显示筹码与附件计数，降级提交展开为引用", async () => {
  let handle: EditorHandle | undefined;
  const submitted: string[] = [];
  const degraded: number[] = [];
  const setup = await testRender(
    () => (
      <ZetaEditor
        metaLabel="probe-model"
        onHandle={(h) => {
          handle = h;
        }}
        onSubmit={(text) => {
          submitted.push(text);
        }}
        onAttachmentDegraded={(count) => {
          degraded.push(count);
        }}
      />
    ),
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("看图 ");
    handle?.addImageAttachment?.("image/png", new Uint8Array([1, 2, 3]));
    await setup.waitForFrame((frame) => frame.includes("[图片]") && frame.includes("附件 1"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    expect(submitted[0]).toContain("[图片:pasted-image-1.png]");
    expect(degraded).toEqual([1]);
  } finally {
    setup.renderer.destroy();
  }
});

test("附件部件：宿主提供部件回调时直达部件载荷", async () => {
  let handle: EditorHandle | undefined;
  const received: readonly PromptPart[] = [];
  const seen: (readonly PromptPart[])[] = [];
  const setup = await testRender(
    () => (
      <ZetaEditor
        onHandle={(h) => {
          handle = h;
        }}
        onSubmit={() => {
          throw new Error("不应走文本路径");
        }}
        onSubmitParts={(parts) => {
          seen.push(parts);
          (received as PromptPart[]).push(...parts);
        }}
      />
    ),
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("看图 ");
    handle?.addImageAttachment?.("image/png", new Uint8Array([1, 2, 3]));
    await setup.waitForFrame((frame) => frame.includes("[图片]"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => seen.length === 1);
    expect(received.length).toBe(2);
    expect(received[0]).toEqual({ type: "text", text: expect.stringContaining("看图") });
    expect(received[1]).toMatchObject({
      type: "image",
      mimeType: "image/png",
      dataBase64: "AQID",
      name: "pasted-image-1.png",
    });
  } finally {
    setup.renderer.destroy();
  }
});
