import { expect, test } from "bun:test";
import { createDraftStore } from "./draft-store";

test("草稿存储：按会话键隔离，空快照删除该键", () => {
  const store = createDraftStore();
  store.save("session-0", { text: "甲草稿", attachments: [] });
  store.save("session-1", { text: "乙草稿", attachments: [] });
  expect(store.load("session-0")?.text).toBe("甲草稿");
  expect(store.load("session-1")?.text).toBe("乙草稿");
  store.save("session-0", { text: "", attachments: [] });
  expect(store.load("session-0")).toBeUndefined();
  expect(store.load("missing")).toBeUndefined();
});

test("草稿存储：暂存栈后入先出、按下标移除并隔离拷贝", () => {
  const store = createDraftStore();
  const snap = { text: "第一条", attachments: [] };
  store.stash(snap);
  store.stash({ text: "第二条", attachments: [] });
  snap.text = "被篡改";
  expect(store.stashList().map((s) => s.text)).toEqual(["第一条", "第二条"]);
  expect(store.stashPop()?.text).toBe("第二条");
  expect(store.stashRemoveAt(0)?.text).toBe("第一条");
  expect(store.stashCount()).toBe(0);
  expect(store.stashPop()).toBeUndefined();
  expect(store.stashRemoveAt(3)).toBeUndefined();
});
