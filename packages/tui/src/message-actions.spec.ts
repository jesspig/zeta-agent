import { describe, expect, test } from "bun:test";
import {
  canRedo,
  copyFailureMessage,
  exportExtension,
  exportFileName,
  exportTranscript,
  findUndoTarget,
  forkRequest,
  lastAssistantCopyText,
  messageCopyText,
  normalizeRenameTitle,
  redo,
  revertBanner,
  sessionIdCopyText,
  undo,
} from "./message-actions";
import type { TimelineDisplayEntry } from "./timeline";

const entries: readonly TimelineDisplayEntry[] = [
  { kind: "user", id: "u1", text: "第一问" },
  { kind: "assistant", id: "a1", text: "第一答", thinking: "内部推理", streaming: false },
  { kind: "tool", id: "t1", name: "read", args: { path: "/probe/secret.ts" }, status: "done", result: "工具输出" },
  { kind: "user", id: "u2", text: "第二问" },
  { kind: "assistant", id: "a2", text: "第二答", thinking: "", streaming: false },
  { kind: "notice", id: "n1", tone: "muted", text: "系统通知" },
];

describe("T-29 消息操作", () => {
  test("条目复制文本：用户与助手取正文，通知可取文本，工具与分组不可复制", () => {
    expect(messageCopyText(entries[0]!)).toBe("第一问");
    expect(messageCopyText(entries[1]!)).toBe("第一答");
    expect(messageCopyText(entries[2]!)).toBeUndefined();
    expect(messageCopyText(entries[5]!)).toBe("系统通知");
  });

  test("复制最后一条助手消息区分无消息与无文本", () => {
    expect(lastAssistantCopyText([])).toEqual({ ok: false, reason: "no-messages" });
    expect(lastAssistantCopyText([entries[0]!])).toEqual({ ok: false, reason: "no-messages" });
    expect(
      lastAssistantCopyText([{ kind: "assistant", id: "a", text: "   ", thinking: "x", streaming: false }]),
    ).toEqual({ ok: false, reason: "no-text" });
    expect(lastAssistantCopyText(entries)).toEqual({ ok: true, text: "第二答" });
    expect(copyFailureMessage("no-text")).toContain("没有文本");
    expect(copyFailureMessage("clipboard-failed")).toContain("剪贴板");
  });

  test("复制会话标识：空值失败，非空成功", () => {
    expect(sessionIdCopyText(undefined)).toEqual({ ok: false, reason: "no-messages" });
    expect(sessionIdCopyText("  ")).toEqual({ ok: false, reason: "no-messages" });
    expect(sessionIdCopyText("ses_123")).toEqual({ ok: true, text: "ses_123" });
  });

  test("Markdown 导出默认不含思考与工具，可按选项包含", () => {
    const plain = exportTranscript(entries, { format: "markdown" });
    expect(plain).toContain("# 会话转录");
    expect(plain).toContain("第一问");
    expect(plain).toContain("第二答");
    expect(plain).not.toContain("内部推理");
    expect(plain).not.toContain("工具输出");
    const full = exportTranscript(entries, { format: "markdown", includeThinking: true, includeTools: true });
    expect(full).toContain("内部推理");
    expect(full).toContain("工具 read");
  });

  test("JSON 导出可解析并可脱敏", () => {
    const raw = exportTranscript(entries, { format: "json" });
    const parsed = JSON.parse(raw) as { version: number; entries: unknown[] };
    expect(parsed.version).toBe(1);
    expect(parsed.entries.length).toBe(entries.length);
    const redacted = exportTranscript(entries, { format: "json", redact: true });
    expect(redacted).not.toContain("/probe/secret.ts");
    expect(redacted).toContain("<path>");
  });

  test("导出文件名含时间戳、随机标识与扩展名", () => {
    const name = exportFileName(Date.UTC(2026, 11, 12, 5, 0, 0), "abcd12", "markdown");
    expect(name.startsWith("transcript-2026-12-12_05-00-00")).toBe(true);
    expect(name.endsWith("-abcd12.md")).toBe(true);
    expect(exportExtension("json")).toBe(".json");
    expect(exportFileName(0, "x", "json").endsWith(".json")).toBe(true);
  });

  test("撤销取回退点之前最近的有文本用户消息；无目标时不变", () => {
    expect(findUndoTarget(entries, entries.length)).toBe(3);
    expect(findUndoTarget(entries, 3)).toBe(0);
    expect(findUndoTarget(entries, 0)).toBeUndefined();
    const first = undo(entries, {});
    expect(first.entryIndex).toBe(3);
    expect(first.prompt).toBe("第二问");
    expect(first.state.revertAt).toBe(3);
    const none = undo([entries[0]!, entries[1]!], { revertAt: 0 });
    expect(none.entryIndex).toBeUndefined();
    expect(none.state.revertAt).toBe(0);
  });

  test("重做只在存在回退标记时可用，清除后恢复全部消息", () => {
    expect(canRedo({})).toBe(false);
    expect(canRedo({ revertAt: 2 })).toBe(true);
    expect(redo({})).toEqual({});
    expect(redo({ revertAt: 2 })).toEqual({});
  });

  test("回退横幅汇总回退点之后的消息并给出重做提示", () => {
    expect(revertBanner(entries, {})).toBeUndefined();
    const banner = revertBanner(entries, { revertAt: 3 }, "ctrl+x r");
    expect(banner?.count).toBe(3);
    expect(banner?.summary).toContain("第二问");
    expect(banner?.redoHint).toContain("ctrl+x r");
    expect(revertBanner(entries, { revertAt: entries.length })).toBeUndefined();
  });

  test("分叉只对用户消息可用并携带提示词", () => {
    expect(forkRequest(entries, 0)).toEqual({ entryIndex: 0, prompt: "第一问" });
    expect(forkRequest(entries, 1)).toBeUndefined();
    expect(forkRequest(entries, 99)).toBeUndefined();
  });

  test("重命名：空白标题请求自动生成", () => {
    expect(normalizeRenameTitle("  新标题  ")).toEqual({ title: "新标题", auto: false });
    expect(normalizeRenameTitle("   ")).toEqual({ auto: true });
  });
});
