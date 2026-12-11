import { expect, test } from "bun:test";
import {
  applyMentionCandidate,
  filterFileCandidates,
  findMentionTrigger,
} from "./candidates";

test("提及触发：末段 @ 开头构成触发并给出跨度", () => {
  expect(findMentionTrigger("look @src/pro")).toEqual({ query: "src/pro", start: 5, end: 13 });
  expect(findMentionTrigger("@")).toEqual({ query: "", start: 0, end: 1 });
  expect(findMentionTrigger("a @b c")).toBeNull();
  expect(findMentionTrigger("mail a@b")).toBeNull();
  expect(findMentionTrigger("double @@x")).toBeNull();
  expect(findMentionTrigger("plain text")).toBeNull();
  expect(findMentionTrigger("")).toBeNull();
});

test("提及触发：查询为空时文件候选保序，查询非空时按模糊分排序", () => {
  const candidates = [
    { path: "src/zeta.ts", kind: "file" as const },
    { path: "src/alpha.ts", kind: "file" as const },
  ];
  expect(filterFileCandidates(candidates, "").map((c) => c.path)).toEqual(["src/zeta.ts", "src/alpha.ts"]);
  expect(filterFileCandidates(candidates, "alp").map((c) => c.path)).toEqual(["src/alpha.ts"]);
});

test("提及应用：替换 @查询段并保留前文", () => {
  const trigger = findMentionTrigger("look @sr")!;
  expect(trigger.query).toBe("sr");
  expect(applyMentionCandidate("look @sr", trigger, { path: "src/index.ts", kind: "file" })).toBe(
    "look @src/index.ts ",
  );
});
