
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
/** 单个附件的上限；多个附件共享同一预算。 */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_BYTES = MAX_ATTACHMENT_BYTES;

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

export type AttachmentLimitError = "single" | "total" | "empty";

export interface AttachmentBudget {
  add(size: number): { readonly ok: true } | { readonly ok: false; readonly reason: AttachmentLimitError; readonly limit: number };
  used(): number;
  remaining(): number;
  reset(): void;
}

/** 共享预算：单个超限或累计超限都拒绝，不改变已用额度。 */
export function createAttachmentBudget(maxTotal = MAX_ATTACHMENT_BYTES): AttachmentBudget {
  let used = 0;
  return {
    add(size) {
      if (!Number.isFinite(size) || size <= 0) return { ok: false, reason: "empty", limit: maxTotal };
      if (size > maxTotal) return { ok: false, reason: "single", limit: maxTotal };
      if (used + size > maxTotal) return { ok: false, reason: "total", limit: maxTotal };
      used += size;
      return { ok: true };
    },
    used: () => used,
    remaining: () => maxTotal - used,
    reset() {
      used = 0;
    },
  };
}

export type AttachmentPathKind = "image" | "pdf" | "svg-text" | "unsupported";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]);

export function classifyAttachmentPath(filePath: string): AttachmentPathKind {
  const match = /\.([A-Za-z0-9]+)$/.exec(filePath.trim());
  const extension = match?.[1]?.toLowerCase() ?? "";
  if (extension === "svg") return "svg-text";
  if (extension === "pdf") return "pdf";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  return "unsupported";
}

/**
 * 路径粘贴拆分：换行或空格分隔，最多 32 个候选，保留 Windows 反斜杠。
 * 不支持的路径留在 remaining 中按文本插入。
 */
export function splitPathPaste(
  raw: string,
  exists: (path: string) => boolean,
  maxCandidates = 32,
): { readonly paths: readonly string[]; readonly remaining: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const tokens = normalized.split(/\n| /).filter((token) => token.length > 0);
  const paths: string[] = [];
  const remaining: string[] = [];
  for (const token of tokens.slice(0, maxCandidates)) {
    if (exists(token)) paths.push(token);
    else remaining.push(token);
  }
  return { paths, remaining: remaining.join(" ") };
}

export interface PathAttachmentLoad {
  readonly attachments: readonly ImageAttachment[];
  readonly rejected: readonly { readonly path: string; readonly reason: AttachmentLimitError | "missing" | "unsupported" }[];
}

/** 读取路径附件：支持的类型读入附件，共享预算，单个失败不中断其余。 */
export async function loadPathAttachments(
  paths: readonly string[],
  options: {
    readonly readFile: (path: string) => Promise<Uint8Array>;
    readonly budget?: AttachmentBudget;
    readonly startIndex?: number;
  },
): Promise<PathAttachmentLoad> {
  const budget = options.budget ?? createAttachmentBudget();
  const attachments: ImageAttachment[] = [];
  const rejected: { path: string; reason: AttachmentLimitError | "missing" | "unsupported" }[] = [];
  let index = options.startIndex ?? 0;
  for (const filePath of paths) {
    const kind = classifyAttachmentPath(filePath);
    if (kind !== "image" && kind !== "pdf") {
      rejected.push({ path: filePath, reason: "unsupported" });
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await options.readFile(filePath);
    } catch {
      rejected.push({ path: filePath, reason: "missing" });
      continue;
    }
    const limit = budget.add(bytes.length);
    if (!limit.ok) {
      rejected.push({ path: filePath, reason: limit.reason });
      continue;
    }
    const mimeType = kind === "pdf" ? "application/pdf" : `image/${/\.([A-Za-z0-9]+)$/.exec(filePath)?.[1]?.toLowerCase() === "jpg" ? "jpeg" : (/\.([A-Za-z0-9]+)$/.exec(filePath)?.[1]?.toLowerCase() ?? "png")}`;
    attachments.push(makeImageAttachment(mimeType, bytes, index));
    index += 1;
  }
  return { attachments, rejected };
}

/** 预览条：最多 3 个可见，多余返回溢出数量。 */
export function previewSlots(
  attachments: readonly ImageAttachment[],
  maxVisible = 3,
): { readonly visible: readonly ImageAttachment[]; readonly overflow: number } {
  return {
    visible: attachments.slice(0, maxVisible),
    overflow: Math.max(0, attachments.length - maxVisible),
  };
}

