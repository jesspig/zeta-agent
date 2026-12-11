import { describe, expect, test } from "bun:test";
import {
  cycleDetailLevel,
  detailLevelLabel,
  filterTimelineItems,
  firstMessageIndex,
  isNavigableMessage,
  lastMessageIndex,
  lastUserMessageIndex,
  navigableMessageIndices,
  nextMessageIndex,
  nextUserMessageIndex,
  previousMessageIndex,
  previousUserMessageIndex,
  stepIndex,
  summarizeMessage,
  userMessageIndices,
  userTimelineItems,
} from "./transcript-navigation";
import type { TimelineDisplayEntry } from "./timeline";

const entries: readonly TimelineDisplayEntry[] = [
  { kind: "user", id: "u1", text: "第一个问题" },
  { kind: "assistant", id: "a1", text: "", thinking: "只思考", streaming: false },
  { kind: "assistant", id: "a2", text: "第一个回答", thinking: "", streaming: false },
  { kind: "tool", id: "t1", name: "read", args: {}, status: "done", result: "x" },
  { kind: "notice", id: "n1", tone: "muted", text: "提示" },
  { kind: "user", id: "u2", text: "  " },
  { kind: "user", id: "u3", text: "第二个问题" },
  {
    kind: "tool-group",
    id: "g1",
    toolIds: ["t2"],
    tools: [{ kind: "tool", id: "t2", name: "bash", args: {}, status: "done" }],
    label: "bash ×1",
    count: 1,
    durationMs: 0,
    hasError: false,
    running: false,
  },
  { kind: "assistant", id: "a3", text: "第二个回答", thinking: "", streaming: true },
];

describe("T-27 转录导航", () => {
  test("只有有可见正文的用户/助手消息可导航", () => {
    expect(navigableMessageIndices(entries)).toEqual([0, 2, 6, 8]);
    expect(isNavigableMessage(entries[1]!)).toBe(false);
    expect(isNavigableMessage(entries[5]!)).toBe(false);
    expect(userMessageIndices(entries)).toEqual([0, 6]);
  });

  test("下一条/上一条以当前下标为基准且不循环", () => {
    expect(nextMessageIndex(entries, -1)).toBe(0);
    expect(nextMessageIndex(entries, 0)).toBe(2);
    expect(nextMessageIndex(entries, 8)).toBeUndefined();
    expect(previousMessageIndex(entries, 8)).toBe(6);
    expect(previousMessageIndex(entries, 0)).toBeUndefined();
    expect(stepIndex([2, 5], 5, 1)).toBeUndefined();
    expect(stepIndex([2, 5], 2, -1)).toBeUndefined();
  });

  test("用户消息专用导航与首末", () => {
    expect(firstMessageIndex(entries)).toBe(0);
    expect(lastMessageIndex(entries)).toBe(8);
    expect(lastUserMessageIndex(entries)).toBe(6);
    expect(nextUserMessageIndex(entries, 0)).toBe(6);
    expect(nextUserMessageIndex(entries, 6)).toBeUndefined();
    expect(previousUserMessageIndex(entries, 6)).toBe(0);
    expect(nextUserMessageIndex([], 0)).toBeUndefined();
    expect(lastUserMessageIndex([entries[1]!])).toBeUndefined();
  });

  test("详细度按低→中→高→低循环并有标签", () => {
    expect(cycleDetailLevel("low")).toBe("medium");
    expect(cycleDetailLevel("medium")).toBe("high");
    expect(cycleDetailLevel("high")).toBe("low");
    expect(detailLevelLabel("low")).toBe("低");
    expect(detailLevelLabel("high")).toBe("高");
  });

  test("时间线列出全部用户消息，最新在前，可过滤", () => {
    const items = userTimelineItems(entries);
    expect(items.map((item) => item.id)).toEqual(["u3", "u1"]);
    expect(items[0]!.entryIndex).toBe(6);
    expect(items[0]!.summary).toBe("第二个问题");
    expect(filterTimelineItems(items, "").length).toBe(2);
    expect(filterTimelineItems(items, "第一").map((item) => item.id)).toEqual(["u1"]);
    expect(filterTimelineItems(items, " 第二个 ").map((item) => item.id)).toEqual(["u3"]);
    expect(filterTimelineItems(items, "不存在")).toEqual([]);
  });

  test("摘要折叠空白并截断", () => {
    expect(summarizeMessage("  第一行\n\n 第二行  ")).toBe("第一行 第二行");
    const long = summarizeMessage("x".repeat(200), 10);
    expect(long.length).toBe(10);
    expect(long.endsWith("…")).toBe(true);
  });
});
