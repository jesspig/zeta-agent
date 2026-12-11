import { expect, test } from "bun:test";
import {
  buildPromptParts,
  classifyPaste,
  expandAttachmentReferences,
  makeImageAttachment,
} from "./attachments";

test("附件分类：binary 或 image mime 判图片，其余判文本", () => {
  expect(classifyPaste({ kind: "binary", mimeType: "image/png" })).toEqual({ kind: "image", mimeType: "image/png" });
  expect(classifyPaste({ mimeType: "image/jpeg" }).kind).toBe("image");
  expect(classifyPaste({ kind: "text" }).kind).toBe("text");
  expect(classifyPaste(undefined).kind).toBe("text");
});

test("附件命名与编码：生成名带序号与扩展名，数据为 base64", () => {
  const attachment = makeImageAttachment("image/jpeg", new Uint8Array([1, 2, 3]), 0);
  expect(attachment.name).toBe("pasted-image-1.jpg");
  expect(attachment.dataBase64).toBe("AQID");
  expect(makeImageAttachment("image/png", new Uint8Array([0]), 1).name).toBe("pasted-image-2.png");
});

test("部件构建：文本段在前，图片按筹码次数入部件，删光筹码不入", () => {
  const one = makeImageAttachment("image/png", new Uint8Array([1]), 0);
  const two = makeImageAttachment("image/png", new Uint8Array([2]), 1);
  const parts = buildPromptParts("看[图片]和[图片]", [one, two]);
  expect(parts.map((part) => part.type)).toEqual(["text", "image", "image"]);
  expect(buildPromptParts("看[图片]", [one, two]).length).toBe(2);
  expect(buildPromptParts("no chip", [one]).map((part) => part.type)).toEqual(["text"]);
  expect(buildPromptParts("[图片]", [one]).map((part) => part.type)).toEqual(["text", "image"]);
});

test("引用展开：按序替换为生成名，多余筹码原样保留", () => {
  const one = makeImageAttachment("image/png", new Uint8Array([1]), 0);
  expect(expandAttachmentReferences("看[图片]![图片]", [one])).toBe("看[图片:pasted-image-1.png]![图片]");
});
