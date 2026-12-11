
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

export function expandAttachmentReferences(text: string, attachments: readonly ImageAttachment[]): string {
  const segments = text.split(IMAGE_CHIP);
  let out = segments[0] ?? "";
  for (let i = 1; i < segments.length; i++) {
    const attachment = attachments[i - 1];
    out += `${attachment === undefined ? IMAGE_CHIP : `[图片:${attachment.name}]`}${segments[i] ?? ""}`;
  }
  return out;
}
