import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPasteRegistry, createSerialQueue } from "./paste";
import {
  MAX_ATTACHMENT_BYTES,
  classifyAttachmentPath,
  createAttachmentBudget,
  loadPathAttachments,
  previewSlots,
  splitPathPaste,
} from "./attachments";

describe("T-24 括号粘贴", () => {
  test("换行统一为 LF：CRLF 与孤立 CR 都归一", () => {
    const registry = createPasteRegistry();
    expect(registry.insert("a\r\nb")).toEqual({ kind: "text", text: "a\nb" });
    expect(registry.insert("c\rd")).toEqual({ kind: "text", text: "c\nd" });
    expect(registry.insert("单行\t制表")).toEqual({ kind: "text", text: "单行\t制表" });
    expect(registry.insert("a\r\nb\rc\n")).toEqual({ kind: "placeholder", text: "[paste #1]", blockId: 1 });
  });

  test("大文本折叠为占位：3 行或超过 150 字符；完整粘贴配置不折叠", () => {
    const registry = createPasteRegistry();
    expect(registry.insert("两行\n文本")).toEqual({ kind: "text", text: "两行\n文本" });
    const folded = registry.insert("一\n二\n三");
    expect(folded.kind).toBe("placeholder");
    expect(folded.text).toBe("[paste #1]");
    expect(registry.expand(1)).toBe("一\n二\n三");
    expect(registry.expand(99)).toBeNull();

    const long = registry.insert("x".repeat(151));
    expect(long.kind).toBe("placeholder");
    const full = createPasteRegistry({ fullPaste: () => true });
    expect(full.insert("一\n二\n三").kind).toBe("text");
  });

  test("同一内容紧邻占位再次粘贴改为展开；展开全部占位恢复原文", () => {
    const registry = createPasteRegistry();
    const first = registry.insert("a\nb\nc");
    expect(first.kind).toBe("placeholder");
    const expanded = registry.insert("a\nb\nc", "[paste #1]");
    expect(expanded.kind).toBe("expanded");
    expect(expanded.text).toBe("a\nb\nc");
    expect(registry.blocks()).toHaveLength(0);

    const one = registry.insert("一\n二\n三");
    const two = registry.insert("四\n五\n六");
    expect(registry.expandPlaceholders(`前${one.text}中${two.text}后`)).toBe("前一\n二\n三中四\n五\n六后");
    expect(registry.isPlaceholder("[paste #9]")).toBe(true);
    expect(registry.isPlaceholder("普通")).toBe(false);
  });

  test("串行队列：后提交的任务等待前一个完成，不交错", async () => {
    const queue = createSerialQueue();
    const order: string[] = [];
    const first = queue(async () => {
      await Bun.sleep(20);
      order.push("first");
      return 1;
    });
    const second = queue(async () => {
      order.push("second");
      return 2;
    });
    const third = queue(async () => {
      order.push("third");
      return 3;
    });
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(order).toEqual(["first", "second", "third"]);
  });
});

describe("T-24 附件预算与路径粘贴", () => {
  test("共享预算：单个与累计超限都拒绝，reset 清零", () => {
    const budget = createAttachmentBudget(MAX_ATTACHMENT_BYTES);
    expect(MAX_ATTACHMENT_BYTES).toBe(20 * 1024 * 1024);
    expect(budget.add(8 * 1024 * 1024)).toEqual({ ok: true });
    expect(budget.add(8 * 1024 * 1024)).toEqual({ ok: true });
    expect(budget.add(8 * 1024 * 1024)).toEqual({ ok: false, reason: "total", limit: MAX_ATTACHMENT_BYTES });
    expect(budget.add(MAX_ATTACHMENT_BYTES + 1)).toEqual({ ok: false, reason: "single", limit: MAX_ATTACHMENT_BYTES });
    expect(budget.add(0)).toEqual({ ok: false, reason: "empty", limit: MAX_ATTACHMENT_BYTES });
    expect(budget.used()).toBe(16 * 1024 * 1024);
    expect(budget.remaining()).toBe(4 * 1024 * 1024);
    budget.reset();
    expect(budget.used()).toBe(0);
  });

  test("路径分类与拆分：保留反斜杠，最多 32 个候选，不存在的留在文本", () => {
    expect(classifyAttachmentPath("a.PNG")).toBe("image");
    expect(classifyAttachmentPath("a.jpg")).toBe("image");
    expect(classifyAttachmentPath("a.pdf")).toBe("pdf");
    expect(classifyAttachmentPath("a.svg")).toBe("svg-text");
    expect(classifyAttachmentPath("a.txt")).toBe("unsupported");
    const exists = (value: string) => value.endsWith(".png") || value.endsWith(".pdf");
    expect(splitPathPaste("C:\\imgs\\a.png note.txt\nC:\\docs\\b.pdf", exists)).toEqual({
      paths: ["C:\\imgs\\a.png", "C:\\docs\\b.pdf"],
      remaining: "note.txt",
    });
    const many = Array.from({ length: 40 }, (_, index) => `f${index}.png`).join(" ");
    expect(splitPathPaste(many, () => true).paths.length).toBe(32);
  });

  test("读取路径附件：真实文件异步读入，缺失与超预算逐项登记", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zeta-attach-"));
    try {
      const png = join(dir, "shot.png");
      const pdf = join(dir, "doc.pdf");
      const txt = join(dir, "note.txt");
      await writeFile(png, new Uint8Array([1, 2, 3]));
      await writeFile(pdf, new Uint8Array([4, 5]));
      await writeFile(txt, "plain");
      const budget = createAttachmentBudget(4);
      const result = await loadPathAttachments(
        [png, pdf, txt, join(dir, "missing.png")],
        { readFile: (file) => readFile(file), budget },
      );
      expect(result.attachments.map((attachment) => attachment.name)).toEqual(["pasted-image-1.png"]);
      expect(result.attachments[0]?.dataBase64).toBe("AQID");
      expect(result.rejected).toEqual([
        { path: pdf, reason: "total" },
        { path: txt, reason: "unsupported" },
        { path: join(dir, "missing.png"), reason: "missing" },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("预览条：最多 3 个可见，多余计数", () => {
    const make = (index: number) => ({ kind: "image" as const, mimeType: "image/png", dataBase64: "AQ==", name: `p${index}.png` });
    expect(previewSlots([])).toEqual({ visible: [], overflow: 0 });
    expect(previewSlots([make(1), make(2)])).toEqual({ visible: [make(1), make(2)], overflow: 0 });
    const five = previewSlots([make(1), make(2), make(3), make(4), make(5)]);
    expect(five.visible.length).toBe(3);
    expect(five.overflow).toBe(2);
  });
});
