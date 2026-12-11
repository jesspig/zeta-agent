import { expect, test } from "bun:test";
import { entrySearchText, findEntryIndices, stepFindHit } from "./find";
import type { TimelineDisplayEntry } from "./timeline";

const entries: readonly TimelineDisplayEntry[] = [
  { kind: "user", id: "u1", text: "Hello World" },
  { kind: "assistant", id: "a1", text: "answer", thinking: "deep THINKING here", streaming: false },
  { kind: "tool", id: "t1", name: "read", args: { path: "/probe/x.ts" }, status: "done", result: "file-body" },
  {
    kind: "tool-group",
    id: "group-t2",
    toolIds: ["t2", "t3"],
    tools: [
      { kind: "tool", id: "t2", name: "grep", args: { pattern: "needle" }, status: "done", result: "hit-line" },
      { kind: "tool", id: "t3", name: "bash", args: {}, status: "done", result: "ok" },
    ],
    label: "grep ×1 · bash ×1",
    count: 2,
    durationMs: 10,
    hasError: false,
    running: false,
  },
  { kind: "notice", id: "n1", tone: "muted", text: "a NOTICE here" },
];

test("查找文本投影：各种类拼接可搜索文本", () => {
  expect(entrySearchText(entries[0]!)).toBe("Hello World");
  expect(entrySearchText(entries[1]!)).toContain("deep THINKING here");
  expect(entrySearchText(entries[2]!)).toContain("/probe/x.ts");
  expect(entrySearchText(entries[2]!)).toContain("file-body");
  expect(entrySearchText(entries[3]!)).toContain("needle");
});

test("查找命中：大小写不敏感、空查询无命中、无匹配为空", () => {
  expect(findEntryIndices(entries, "hello")).toEqual([0]);
  expect(findEntryIndices(entries, "thinking")).toEqual([1]);
  expect(findEntryIndices(entries, "HIT-LINE")).toEqual([3]);
  expect(findEntryIndices(entries, "")).toEqual([]);
  expect(findEntryIndices(entries, "absent")).toEqual([]);
});

test("查找步进：环绕循环，无命中为 -1", () => {
  expect(stepFindHit(0, 1, 3)).toBe(1);
  expect(stepFindHit(2, 1, 3)).toBe(0);
  expect(stepFindHit(0, -1, 3)).toBe(2);
  expect(stepFindHit(0, 1, 0)).toBe(-1);
});
