import { describe, expect, test } from "bun:test";
import { createDialogStack, type DialogEntry } from "./dialog-stack";

function entry(id: string, closed: string[], source?: string): DialogEntry {
  return {
    id,
    ...(source !== undefined ? { source } : {}),
    render: () => <text>{id}</text>,
    onClose: () => closed.push(id),
  };
}

describe("对话框栈", () => {
  test("打开压入模态并暂停输入，关闭后延迟恢复焦点", async () => {
    const stack = createDialogStack({ restoreDelayMs: 5 });
    try {
      const closed: string[] = [];
      expect(stack.open(entry("a", closed))).toBe(true);
      expect(stack.isOpen()).toBe(true);
      expect(stack.top()?.id).toBe("a");
      expect(stack.focus.isPaused()).toBe(true);
      expect(stack.close()).toBe(true);
      expect(stack.isOpen()).toBe(false);
      // 关闭后约 1 毫秒才恢复；立即读取仍处于暂停。
      expect(stack.focus.isPaused()).toBe(true);
      await Bun.sleep(20);
      expect(stack.focus.isPaused()).toBe(false);
      expect(closed).toEqual(["a"]);
    } finally {
      stack.dispose();
    }
  });

  test("同一对话框同一来源重复打开被忽略，不同来源替换", () => {
    const stack = createDialogStack();
    try {
      const closed: string[] = [];
      expect(stack.open(entry("a", closed, "model"))).toBe(true);
      expect(stack.open(entry("a", closed, "model"))).toBe(false);
      expect(closed).toEqual([]);
      expect(stack.open(entry("a", closed, "palette"))).toBe(true);
      expect(closed).toEqual(["a"]);
      expect(stack.size()).toBe(1);
      expect(stack.top()?.source).toBe("palette");
    } finally {
      stack.dispose();
    }
  });

  test("打开另一个对话框时旧对话框关闭回调各执行一次", () => {
    const stack = createDialogStack();
    try {
      const closed: string[] = [];
      stack.open(entry("a", closed));
      stack.open(entry("b", closed));
      expect(closed).toEqual(["a"]);
      expect(stack.top()?.id).toBe("b");
      stack.closeAll();
      expect(closed).toEqual(["a", "b"]);
      expect(stack.isOpen()).toBe(false);
    } finally {
      stack.dispose();
    }
  });

  test("关闭回调抛错不阻断新对话框显示", () => {
    const stack = createDialogStack();
    try {
      stack.open({ id: "bad", render: () => <text>bad</text>, onClose: () => { throw new Error("boom"); } });
      expect(stack.open(entry("good", []))).toBe(true);
      expect(stack.top()?.id).toBe("good");
    } finally {
      stack.dispose();
    }
  });

  test("快速开关不残留：最终为空且每次打开对应一次关闭", () => {
    const stack = createDialogStack();
    try {
      const closed: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        stack.open(entry(`d${i}`, closed));
        stack.close();
      }
      expect(stack.isOpen()).toBe(false);
      expect(stack.entries()).toEqual([]);
      expect(closed.length).toBe(20);
      expect(new Set(closed).size).toBe(20);
    } finally {
      stack.dispose();
    }
  });

  test("dispose 立即释放模态并清空", () => {
    const stack = createDialogStack();
    const closed: string[] = [];
    stack.open(entry("a", closed));
    stack.dispose();
    expect(stack.isOpen()).toBe(false);
    expect(closed).toEqual(["a"]);
    expect(stack.focus.isPaused()).toBe(false);
  });
});
