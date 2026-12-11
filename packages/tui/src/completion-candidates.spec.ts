import { describe, expect, test } from "bun:test";
import {
  applyMentionChip,
  createDirectoryCandidates,
  filterMentionCandidates,
  findDirectoryTrigger,
  findMentionTrigger,
  mergeMentionCandidates,
  parseMentionQuery,
  removeMentionChip,
} from "./candidates";
import { rankCompletions } from "./completion";

describe("T-25 提及查询与行号范围", () => {
  test("拆分 #行号 与 #起-止；结束不大于起始时忽略", () => {
    const trigger = (text: string) => findMentionTrigger(text)!;
    expect(parseMentionQuery(trigger("@file.ts#12-34"))).toEqual({ query: "file.ts", lineRange: { start: 12, end: 34 } });
    expect(parseMentionQuery(trigger("@file.ts#12"))).toEqual({ query: "file.ts", lineRange: { start: 12, end: undefined } });
    expect(parseMentionQuery(trigger("@file.ts#12-5"))).toEqual({ query: "file.ts", lineRange: { start: 12, end: undefined } });
    expect(parseMentionQuery(trigger("@plain"))).toEqual({ query: "plain" });
    expect(parseMentionQuery(trigger("@dir/#x"))).toEqual({ query: "dir/#x" });
  });
});

describe("T-25 候选来源与排序", () => {
  test("来源顺序：技能 → 引用 → 代理 → 文件；隐藏项与副代理被排除", () => {
    const items = mergeMentionCandidates({
      skills: ["review", "build"],
      references: [{ name: "alias-a" }, { name: "hidden-ref", hidden: true }],
      agents: [{ name: "lead" }, { name: "worker" }, { name: "shadow", hidden: true }, { name: "helper", primary: false }],
      files: [{ path: "src/a.ts", kind: "file" }],
    });
    expect(items.map((item) => item.id)).toEqual([
      "@review", "@build", "@alias-a", "@lead", "@worker", "@src/a.ts",
    ]);
    expect(items[0]).toMatchObject({ description: "技能", kind: "skill" });
    expect(items[2]).toMatchObject({ description: "引用", kind: "reference" });
    expect(items[3]).toMatchObject({ description: "代理", kind: "agent" });
    expect(items[5]).toMatchObject({ description: "文件", kind: "file" });
  });

  test("文件候选保持服务端顺序并按 20 条截断；命名候选按模糊分排序", () => {
    const files = Array.from({ length: 30 }, (_, index) => ({ path: `f${String(index).padStart(2, "0")}.ts`, kind: "file" as const }));
    const items = mergeMentionCandidates({
      skills: ["zeta", "apple-z"],
      files,
    });
    const filtered = filterMentionCandidates(items, "z");
    expect(filtered.filter((item) => item.kind === "file").map((item) => item.id)).toEqual(
      files.slice(0, 20).filter((file) => file.path.includes("z")).map((file) => `@${file.path}`),
    );
    expect(filtered.filter((item) => item.kind === "skill").map((item) => item.id)).toEqual(["@zeta", "@apple-z"]);
    expect(filterMentionCandidates(items, "").filter((item) => item.kind === "file")).toHaveLength(20);
  });

  test("补全排序：前缀命中得分加倍，同分保持原序，可保序与限量", () => {
    expect(rankCompletions("ab", ["xab", "abx", "a-b"])[0]).toBe("abx");
    expect(rankCompletions("ab", ["xab", "a-b"])).toEqual(["xab", "a-b"]);
    expect(rankCompletions("ab", ["abx", "abc"], { limit: 1 })).toEqual(["abx"]);
    const files = ["src/z.ts", "src/a.ts"];
    expect(rankCompletions("src", files, { preserveOrder: true })).toEqual(files);
    expect(rankCompletions("zzz", ["abc"])).toEqual([]);
  });
});

describe("T-25 目录补全", () => {
  test("触发：仅 /cd 加空白后在行首生效", () => {
    expect(findDirectoryTrigger("/cd ")).toEqual({ query: "" });
    expect(findDirectoryTrigger("/cd src/util")).toEqual({ query: "src/util" });
    expect(findDirectoryTrigger(" /cd src")).toBeNull();
    expect(findDirectoryTrigger("/cdx src")).toBeNull();
    expect(findDirectoryTrigger("/cd src\nmore")).toBeNull();
  });

  test("排序：空查询先列最近目录（最新在前，最多 10），再接子目录并去重", () => {
    const recent = Array.from({ length: 12 }, (_, index) => `recent/${index}`);
    const items = createDirectoryCandidates({ recent, subdirectories: ["recent/0", "src", "src/util"], query: "" });
    expect(items.slice(0, 10).map((item) => item.primary)).toEqual(recent.slice(0, 10));
    expect(items.filter((item) => item.recent === true)).toHaveLength(10);
    expect(items.map((item) => item.primary)).toEqual([...recent.slice(0, 10), "src", "src/util"]);
    const filtered = createDirectoryCandidates({ recent, subdirectories: ["recent/0", "src", "src/util"], query: "SRC" });
    expect(filtered.map((item) => item.primary)).toEqual(["src", "src/util"]);
    expect(filtered.every((item) => item.recent !== true)).toBe(true);
    expect(createDirectoryCandidates({ recent: ["a/"], subdirectories: [], query: "" })[0]?.primary).toBe("a");
  });
});

describe("T-25 提及芯片应用", () => {
  test("插入带尾随空格；下一字符已是空格则不重复", () => {
    const text = "look @sr";
    const trigger = findMentionTrigger(text)!;
    expect(applyMentionChip(text, trigger, { path: "src/a.ts", kind: "file" }).text).toBe("look @src/a.ts ");
    const spaced = "look @sr tail";
    const spacedTrigger = findMentionTrigger("look @sr")!;
    expect(applyMentionChip(spaced, spacedTrigger, { path: "src/a.ts", kind: "file" }).text).toBe("look @src/a.ts tail");
  });

  test("同一文件先去重再插入（移动原芯片），技能不重复插入", () => {
    const text = "@src/a.ts 和 @sr";
    const trigger = { query: "sr", start: text.length - 3, end: text.length };
    const result = applyMentionChip(text, trigger, { path: "src/a.ts", kind: "file" });
    expect(result.moved).toBe(true);
    expect(result.text.match(/@src\/a\.ts/g)).toHaveLength(1);
    expect(result.text).toBe("和 @src/a.ts ");
    const skillText = "use @review and @re";
    const skillTrigger = { query: "re", start: skillText.length - 3, end: skillText.length };
    const duplicate = applyMentionChip(skillText, skillTrigger, { path: "review", kind: "skill" });
    expect(duplicate).toMatchObject({ text: skillText, duplicate: true });
  });

  test("行号范围写入芯片；移除芯片连同尾随空格", () => {
    const text = "see @file.ts#12-34 and @other.ts";
    const trigger = { query: "file.ts#12-34", start: 4, end: 19 };
    const applied = applyMentionChip("see @fil", { query: "fil", start: 4, end: 8 }, { path: "file.ts", kind: "file" }, { lineRange: { start: 12, end: 34 } });
    expect(applied.text).toBe("see @file.ts#12-34 ");
    expect(removeMentionChip(text, "file.ts")).toEqual({ text: "see and @other.ts", removed: true });
    expect(removeMentionChip("see @other.ts", "file.ts")).toEqual({ text: "see @other.ts", removed: false });
    expect(trigger.start).toBe(4);
  });
});
