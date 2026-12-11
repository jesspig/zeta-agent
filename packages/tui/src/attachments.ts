/** 编辑器附件模型（IF-07）：图片以筹码占位内联在文本中，提交时展开为部件或引用。 */

export interface ImageAttachment {
  readonly kind: "image";
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly name: string;
}

export type PromptPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly dataBase64: string; readonly name: string };

export const IMAGE_CHIP = "[图片]";
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function extensionForMime(mimeType: string): string {
  const key = mimeType.toLowerCase();
  if (key === "image/png") return "png";
  if (key === "image/jpeg") return "jpg";
  if (key === "image/gif") return "gif";
  if (key === "image/webp") return "webp";
  if (key === "image/bmp") return "bmp";
  return "bin";
}

export function makeImageAttachment(mimeType: string, bytes: Uint8Array, index: number): ImageAttachment {
  return {
    kind: "image",
    mimeType,
    dataBase64: Buffer.from(bytes).toString("base64"),
    name: `pasted-image-${index + 1}.${extensionForMime(mimeType)}`,
  };
}

export interface PasteClassification {
  readonly kind: "text" | "image";
  readonly mimeType?: string;
}

/** 粘贴分类：metadata 标明 binary 或 mimeType 为 image 时判图片，其余按文本。 */
export function classifyPaste(
  metadata: { readonly mimeType?: string; readonly kind?: string } | undefined,
): PasteClassification {
  const mime = metadata?.mimeType;
  if (metadata?.kind === "binary" || (mime !== undefined && mime.startsWith("image/"))) {
    return { kind: "image", mimeType: mime ?? "image/png" };
  }
  return { kind: "text" };
}

function chipCount(text: string): number {
  return text.split(IMAGE_CHIP).length - 1;
}

/**
 * 构建部件载荷：文本段在前，图片段按筹码出现次数顺序跟随；
 * 筹码被删光时附件不入部件；纯图片（无文本）时只发图片段。
 */
export function buildPromptParts(text: string, attachments: readonly ImageAttachment[]): readonly PromptPart[] {
  const parts: PromptPart[] = [];
  if (text.length > 0) parts.push({ type: "text", text });
  const usable = attachments.slice(0, chipCount(text));
  for (const attachment of usable) {
    parts.push({
      type: "image",
      mimeType: attachment.mimeType,
      dataBase64: attachment.dataBase64,
      name: attachment.name,
    });
  }
  return parts;
}

/** 降级引用展开：按出现顺序把筹码替换为 `[图片:<生成名>]`，多余筹码原样保留。 */
export function expandAttachmentReferences(text: string, attachments: readonly ImageAttachment[]): string {
  const segments = text.split(IMAGE_CHIP);
  let out = segments[0] ?? "";
  for (let i = 1; i < segments.length; i++) {
    const attachment = attachments[i - 1];
    out += `${attachment === undefined ? IMAGE_CHIP : `[图片:${attachment.name}]`}${segments[i] ?? ""}`;
  }
  return out;
}
