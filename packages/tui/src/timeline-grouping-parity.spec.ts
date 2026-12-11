import { describe, expect, test } from "bun:test";
import {
  defaultGroupExpanded,
  expandableGroupIds,
  groupTimelineEntries,
  mountUnits,
  type TimelineEntry,
} from "./timeline";

function tool(id: string, name = "read", status: "running" | "done" | "error" = "done"): TimelineEntry {
  return { kind: "tool", id, name, args: {}, status, result: status === "done" ? "ok" : undefined };
}

const base: readonly TimelineEntry[] = [
  { kind: "user", id: "u1", text: "问题" },
  tool("t1", "read"),
  tool("t2", "grep"),
  {
    kind: "assistant",
    id: "a1",
    text: "",
    thinking: "第一段思考",
    streaming: false,
  },
  { kind: "assistant", id: "a2", text: "", thinking: "第二段思考\n更多", streaming: false },
  { kind: "assistant", id: "a3", text: "答案", thinking: "", streaming: false },
  tool("t3", "bash"),
];

describe("T-27 分组与详细度", () => {
  test("默认只合并相邻工具，探索类工具标记为 explore", () => {
    const display = groupTimelineEntries(base);
    expect(display.map((entry) => entry.kind)).toEqual(["user", "tool-group", "group", "assistant", "tool"]);
    const group = display[1];
    expect(group?.kind).toBe("tool-group");
    if (group?.kind === "tool-group") {
      expect(group.group).toBe("explore");
      expect(group.label).toBe("read ×1 · grep ×1");
    }
    const bash = display[4];
    expect(bash?.kind).toBe("tool");
  });

  test("分组关闭时成员逐条渲染，分组头消失", () => {
    const display = groupTimelineEntries(base, { grouping: false });
    expect(display.length).toBe(base.length);
    expect(display.every((entry) => entry.kind !== "tool-group" && entry.kind !== "group")).toBe(true);
  });

  test("低详细度把工具与纯思考包进活动分组，思考作为子分组嵌套", () => {
    const display = groupTimelineEntries(base, { detail: "low" });
    const activity = display.find((entry) => entry.kind === "group" && entry.group === "activity");
    expect(activity).toBeDefined();
    if (activity?.kind === "group") {
      expect(activity.children.some((child) => child.kind === "tool-group")).toBe(true);
      const thinking = activity.children.find((child) => child.kind === "group" && child.group === "thinking");
      expect(thinking).toBeDefined();
      if (thinking?.kind === "group") {
        expect(thinking.count).toBe(2);
        expect(thinking.label).toContain("第一段思考");
      }
    }
    const textAnswer = display.find((entry) => entry.kind === "assistant" && entry.text === "答案");
    expect(textAnswer).toBeDefined();
  });

  test("中/高详细度不包活动层；高档默认展开探索与指令", () => {
    const medium = groupTimelineEntries(base, { detail: "medium" });
    expect(medium.some((entry) => entry.kind === "group" && entry.group === "activity")).toBe(false);
    expect(medium.some((entry) => entry.kind === "group" && entry.group === "thinking")).toBe(true);
    expect(defaultGroupExpanded("medium", "explore")).toBe(false);
    expect(defaultGroupExpanded("high", "explore")).toBe(true);
    expect(defaultGroupExpanded("high", "thinking")).toBe(false);
    expect(defaultGroupExpanded("low", "activity")).toBe(false);
  });

  test("提问类工具永远独立成行，并打断相邻合并", () => {
    const entries: readonly TimelineEntry[] = [
      tool("t1", "read"),
      tool("q1", "question"),
      tool("t2", "read"),
    ];
    const display = groupTimelineEntries(entries);
    expect(display.map((entry) => (entry.kind === "tool" ? entry.name : entry.kind))).toEqual([
      "read",
      "question",
      "read",
    ]);
  });

  test("运行中成员不计入摘要计数，以首个运行项状态呈现", () => {
    const entries: readonly TimelineEntry[] = [tool("t1", "read", "done"), tool("t2", "bash", "running")];
    const display = groupTimelineEntries(entries);
    const group = display[0];
    expect(group?.kind).toBe("tool-group");
    if (group?.kind === "tool-group") {
      expect(group.running).toBe(true);
      expect(group.label).toBe("bash 运行中 · read ×1");
    }
  });

  test("错误聚合到分组头", () => {
    const entries: readonly TimelineEntry[] = [tool("t1", "read", "done"), tool("t2", "read", "error")];
    const display = groupTimelineEntries(entries);
    const group = display[0];
    expect(group?.kind === "tool-group" && group.hasError).toBe(true);
  });

  test("挂载单位：折叠分组算一个，展开后按子项逐个计", () => {
    const display = groupTimelineEntries(base, { detail: "low" });
    const activity = display.find((entry) => entry.kind === "group" && entry.group === "activity");
    expect(activity).toBeDefined();
    if (activity === undefined) return;
    expect(mountUnits(activity, new Set())).toBe(1);
    const withActivity = mountUnits(activity, new Set([activity.id]));
    expect(withActivity).toBeGreaterThan(1);
    const ids = expandableGroupIds(display);
    expect(ids).toContain(activity.id);
    expect(ids.length).toBeGreaterThan(1);
    const allExpanded = new Set(ids);
    expect(mountUnits(activity, allExpanded)).toBeGreaterThan(withActivity);
  });
});
