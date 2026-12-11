import { describe, expect, test } from "bun:test";
import {
  canQueuePrompt,
  createInterruptController,
  createPromptLeader,
  isExitWord,
  resolveSubmitIntent,
  shouldArchiveDraft,
} from "./editor-controls";

describe("T-22 提交与换行判定", () => {
  test("逐键矩阵：回车提交，shift/ctrl 回车与 ctrl+j 换行，alt 回车排队", () => {
    expect(resolveSubmitIntent({ name: "return" })).toBe("submit");
    expect(resolveSubmitIntent({ name: "enter" })).toBe("submit");
    expect(resolveSubmitIntent({ name: "return", shift: true })).toBe("newline");
    expect(resolveSubmitIntent({ name: "return", ctrl: true })).toBe("newline");
    expect(resolveSubmitIntent({ name: "return", meta: true })).toBe("queue");
    expect(resolveSubmitIntent({ name: "return", option: true })).toBe("queue");
    expect(resolveSubmitIntent({ name: "j", ctrl: true })).toBe("newline");
    expect(resolveSubmitIntent({ name: "j" })).toBeNull();
    expect(resolveSubmitIntent({ name: "return", eventType: "release" })).toBeNull();
    expect(resolveSubmitIntent({ name: "return", isComposing: true })).toBeNull();
  });

  test("退出词区分大小写并忽略首尾空白", () => {
    expect(isExitWord(" exit ")).toBe(true);
    expect(isExitWord("quit")).toBe(true);
    expect(isExitWord(":q")).toBe(true);
    expect(isExitWord("Exit")).toBe(false);
    expect(isExitWord("exit now")).toBe(false);
    expect(isExitWord("")).toBe(false);
  });
});

describe("T-22 排队限制", () => {
  test("正常内容可排队；空、shell、退出词、带参数斜杠与编辑器上下文被拒", () => {
    expect(canQueuePrompt("继续修复测试")).toEqual({ ok: true });
    expect(canQueuePrompt(" /compact")).toEqual({ ok: true });
    expect(canQueuePrompt("   ")).toEqual({ ok: false, reason: "empty" });
    expect(canQueuePrompt("ls -la", { shell: true })).toEqual({ ok: false, reason: "shell" });
    expect(canQueuePrompt("quit")).toEqual({ ok: false, reason: "exit-word" });
    expect(canQueuePrompt("/rename 新标题")).toEqual({ ok: false, reason: "slash-arguments" });
    expect(canQueuePrompt("有草稿", { editorContext: true })).toEqual({ ok: false, reason: "editor-context" });
  });
});

describe("T-22 Esc 二次确认窗口", () => {
  test("第一次进入确认态，窗口内第二次中断，超时后重新计数", () => {
    let clock = 1000;
    const interrupt = createInterruptController({ windowMs: 5000, now: () => clock });
    expect(interrupt.isArmed()).toBe(false);
    expect(interrupt.press()).toBe("armed");
    expect(interrupt.isArmed()).toBe(true);
    expect(interrupt.remaining()).toBe(5000);
    clock += 1200;
    expect(interrupt.remaining()).toBe(5000 - 1200);
    expect(interrupt.press()).toBe("interrupted");
    expect(interrupt.isArmed()).toBe(false);

    expect(interrupt.press()).toBe("armed");
    clock += 5000 + 1;
    expect(interrupt.isArmed()).toBe(false);
    expect(interrupt.remaining()).toBe(0);
    expect(interrupt.press()).toBe("armed");
    interrupt.disarm();
    expect(interrupt.isArmed()).toBe(false);
  });
});

describe("T-22 leader 前缀序列", () => {
  const commands = [
    { name: "prompt.queue", key: { name: "return" } },
    { name: "prompt.editor", key: { name: "e" } },
    { name: "prompt.images", key: { name: "i" } },
    { name: "queue.list", key: { name: "q" } },
  ];

  test("leader 待定后命中命令；未知键被消费；普通键直接放行", () => {
    const leader = createPromptLeader({ commands });
    expect(leader.feed({ name: "a" })).toEqual({ kind: "none" });
    expect(leader.feed({ name: "x", ctrl: true })).toEqual({ kind: "pending" });
    expect(leader.isPending()).toBe(true);
    expect(leader.feed({ name: "return" })).toEqual({ kind: "command", command: "prompt.queue" });
    expect(leader.isPending()).toBe(false);

    leader.feed({ name: "x", ctrl: true });
    expect(leader.feed({ name: "z" })).toEqual({ kind: "consumed" });

    leader.feed({ name: "x", ctrl: true });
    expect(leader.feed({ name: "e" })).toEqual({ kind: "command", command: "prompt.editor" });
  });

  test("超时后待定清空，下一键按全新输入处理；clear 立即复位", () => {
    let clock = 0;
    const leader = createPromptLeader({ commands, timeoutMs: 2000, now: () => clock });
    leader.feed({ name: "x", ctrl: true });
    clock += 1999;
    expect(leader.isPending()).toBe(true);
    expect(leader.feed({ name: "return" })).toEqual({ kind: "command", command: "prompt.queue" });

    leader.feed({ name: "x", ctrl: true });
    clock += 2001;
    expect(leader.isPending()).toBe(false);
    expect(leader.feed({ name: "return" })).toEqual({ kind: "none" });

    leader.feed({ name: "x", ctrl: true });
    leader.clear();
    expect(leader.isPending()).toBe(false);
  });
});

describe("T-22 清空归档规则", () => {
  test("长草稿与含芯片草稿入历史，短文本不入", () => {
    expect(shouldArchiveDraft("short")).toBe(false);
    expect(shouldArchiveDraft("x".repeat(20))).toBe(true);
    expect(shouldArchiveDraft("图 [图片]", 1)).toBe(true);
    expect(shouldArchiveDraft("[paste #1]")).toBe(true);
    expect(shouldArchiveDraft("[文件:src/a.ts]")).toBe(true);
    expect(shouldArchiveDraft("[代理:build]")).toBe(true);
    expect(shouldArchiveDraft("普通短句", 0)).toBe(false);
  });
});