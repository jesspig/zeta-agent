import { describe, expect, test } from "bun:test";
import {
  findCountLabel,
  findEntryIndices,
  findHighlightToken,
  findMatches,
  findOccurrences,
  findRanges,
  findableText,
  normalizeFindQuery,
  shouldResetFindHit,
  stepFindHit,
} from "./find";
import type { TimelineDisplayEntry } from "./timeline";

const entries: readonly TimelineDisplayEntry[] = [
  { kind: "user", id: "u1", text: "  Hello World  " },
  {
    kind: "assistant",
    id: "a1",
    text: "answer Hello again",
    thinking: "SECRET-THOUGHT hello",
    streaming: false,
  },
  { kind: "tool", id: "t1", name: "read", args: { path: "/probe/hello.ts" }, status: "done", result: "hello-body" },
  { kind: "notice", id: "n1", tone: "muted", text: "hello notice" },
  {
    kind: "group",
    id: "g1",
    group: "thinking",
    children: [{ kind: "assistant", id: "a2", text: "hello nested", thinking: "", streaming: false }],
    label: "hello label",
    count: 1,
    durationMs: 0,
    hasError: false,
    running: false,
  },
  { kind: "assistant", id: "a3", text: "", thinking: "hello only thinking", streaming: false },
];

describe("T-28 转录内查找", () => {
  test("可搜索范围只含用户文本与助手文本部分", () => {
    expect(findableText(entries[0]!)).toBe("  Hello World  ");
    expect(findableText(entries[1]!)).toBe("answer Hello again");
    expect(findableText(entries[2]!)).toBeUndefined();
    expect(findableText(entries[3]!)).toBeUndefined();
    expect(findableText(entries[4]!)).toBeUndefined();
    expect(findableText(entries[5]!)).toBe("");
  });

  test("纯文本、大小写不敏感、忽略首尾空白，区间按出现顺序且不重叠", () => {
    expect(normalizeFindQuery("  hello \n")).toBe("hello");
    expect(findMatches(entries, "  hello  ").map((match) => match.entryIndex)).toEqual([0, 1]);
    expect(findMatches(entries, "")).toEqual([]);
    expect(findMatches(entries, "   ")).toEqual([]);
    expect(findMatches(entries, "absent")).toEqual([]);
    expect(findRanges("aaa", "aa")).toEqual([{ start: 0, end: 2 }]);
    expect(findRanges("abABab", "ab")).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
      { start: 4, end: 6 },
    ]);
  });

  test("展开为逐次出现的匹配，序号连续", () => {
    const occurrences = findOccurrences(entries, "hello");
    expect(occurrences.map((occurrence) => occurrence.entryIndex)).toEqual([0, 1]);
    expect(occurrences.map((occurrence) => occurrence.ordinal)).toEqual([0, 1]);
    expect(occurrences[1]!.range).toEqual({ start: 7, end: 12 });
  });

  test("仅大小写或空白变化时保持当前项，否则重置", () => {
    expect(shouldResetFindHit("hello", "HELLO")).toBe(false);
    expect(shouldResetFindHit("hello", "  hello  ")).toBe(false);
    expect(shouldResetFindHit("hello", "hello world")).toBe(true);
    expect(shouldResetFindHit("", "a")).toBe(true);
  });

  test("计数显示：空查询无标签，无匹配显式提示，当前项夹在范围内", () => {
    expect(findCountLabel("", 0, 0)).toBe("");
    expect(findCountLabel("  ", 0, 3)).toBe("");
    expect(findCountLabel("hello", 0, 0)).toBe("无匹配");
    expect(findCountLabel("hello", 1, 3)).toBe("2/3");
    expect(findCountLabel("hello", 9, 3)).toBe("3/3");
    expect(findCountLabel("hello", -2, 3)).toBe("1/3");
  });

  test("匹配步进环绕；当前项与其它项使用不同高亮", () => {
    expect(stepFindHit(0, 1, 3)).toBe(1);
    expect(stepFindHit(2, 1, 3)).toBe(0);
    expect(stepFindHit(0, -1, 3)).toBe(2);
    expect(stepFindHit(0, 1, 0)).toBe(-1);
    expect(findHighlightToken(true)).not.toBe(findHighlightToken(false));
  });

  test("既有宽投影保持兼容：思考、工具与通知仍可被旧接口检索", () => {
    expect(findEntryIndices(entries, "SECRET-THOUGHT")).toEqual([1]);
    expect(findEntryIndices(entries, "/probe/hello.ts")).toEqual([2]);
    expect(findEntryIndices(entries, "hello notice")).toEqual([3]);
    expect(findEntryIndices(entries, "")).toEqual([]);
  });
});
