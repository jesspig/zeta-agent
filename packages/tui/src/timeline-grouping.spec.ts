import { expect, test } from "bun:test";
import { groupTimelineEntries, mergeNotices, type TimelineEntry } from "./timeline";

function tool(id: string, name: string, extra: Partial<TimelineEntry & object> = {}): TimelineEntry {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    name,
    args: {},
    status: "done",
    ...extra,
  } as TimelineEntry;
}

test("工具分组：连续三工具合并为组行，标签计数与耗时合计", () => {
  const entries: TimelineEntry[] = [
    { kind: "user", id: "u1", text: "q" },
    tool("t1", "read", { durationMs: 1200 }),
    tool("t2", "read", { durationMs: 800 }),
    tool("t3", "bash", { durationMs: 300, status: "error" }),
    { kind: "assistant", id: "a1", text: "done", thinking: "", streaming: false },
  ];
  const display = groupTimelineEntries(entries);
  expect(display.map((e) => e.kind)).toEqual(["user", "tool-group", "assistant"]);
  const group = display[1]!;
  if (group.kind !== "tool-group") throw new Error("expected group");
  expect(group.label).toBe("read ×2 · bash ×1");
  expect(group.count).toBe(3);
  expect(group.durationMs).toBe(2300);
  expect(group.hasError).toBe(true);
  expect(group.running).toBe(false);
  expect(group.toolIds).toEqual(["t1", "t2", "t3"]);
});

test("工具分组：单条保持原样，通知与消息打断分组", () => {
  const single = groupTimelineEntries([tool("t1", "read")]);
  expect(single[0]?.kind).toBe("tool");

  const broken = groupTimelineEntries([
    tool("t1", "read"),
    { kind: "notice", id: "n1", tone: "muted", text: "note" },
    tool("t2", "read"),
    tool("t3", "grep", { status: "running" }),
  ]);
  expect(broken.map((e) => e.kind)).toEqual(["tool", "notice", "tool-group"]);
  const group = broken[2]!;
  if (group.kind !== "tool-group") throw new Error("expected group");
  expect(group.running).toBe(true);
  expect(groupTimelineEntries([])).toEqual([]);
});

test("通知合并：按产生位置插入，未标记位置的通知追加末尾", () => {
  const entries: TimelineEntry[] = [
    { kind: "user", id: "u1", text: "第一问" },
    { kind: "assistant", id: "a1", text: "第一答", thinking: "", streaming: false },
    { kind: "user", id: "u2", text: "第二问" },
  ];
  const merged = mergeNotices(entries, [
    { kind: "notice", id: "n1", tone: "muted", text: "开头通知", atIndex: 0 },
    { kind: "notice", id: "n2", tone: "muted", text: "中途通知", atIndex: 1 },
    { kind: "notice", id: "n3", tone: "muted", text: "末尾通知" },
  ]);
  expect(merged.map((e) => e.id)).toEqual(["n1", "u1", "n2", "a1", "u2", "n3"]);
  expect(mergeNotices(entries, [])).toEqual(entries);
});
