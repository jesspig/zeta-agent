import { describe, expect, test } from "bun:test";
import { createFocusController, createFocusScopeStack, createManagedInput } from "./keymap-focus";

describe("T-20 焦点作用域", () => {
  test("只有栈顶作用域可达，弹出后恢复前一个", () => {
    const stack = createFocusScopeStack();
    const editor = stack.pushScope({ id: "editor" });
    expect(stack.isReachable("editor")).toBe(true);
    const dialog = stack.pushScope({ id: "dialog" });
    expect(stack.isReachable("dialog")).toBe(true);
    expect(stack.isReachable("editor")).toBe(false);
    dialog();
    expect(stack.isReachable("editor")).toBe(true);
    dialog();
    expect(stack.top()?.id).toBe("editor");
    editor();
    expect(stack.top()).toBeUndefined();
  });

  test("禁用的作用域不可达；嵌套作用域取合取", () => {
    const stack = createFocusScopeStack();
    let parentEnabled = true;
    stack.pushScope({ id: "parent", enabled: () => parentEnabled });
    stack.pushScope({ id: "child" });
    expect(stack.reachable()?.id).toBe("child");
    parentEnabled = false;
    expect(stack.reachable()).toBeUndefined();
    expect(stack.isReachable("child")).toBe(false);
    parentEnabled = true;
    expect(stack.reachable()?.id).toBe("child");
  });

  test("并发压栈与卸载不残留", () => {
    const stack = createFocusScopeStack();
    const disposers = Array.from({ length: 5 }, (_, index) => stack.pushScope({ id: `scope-${index}` }));
    expect(stack.scopes()).toHaveLength(5);
    for (const dispose of [...disposers].reverse()) dispose();
    expect(stack.scopes()).toHaveLength(0);
    expect(stack.reachable()).toBeUndefined();
  });
});

describe("T-20 输入托管", () => {
  test("多行编辑器接管，单行输入框与失焦释放", () => {
    const input = createManagedInput();
    expect(input.isManaged()).toBe(false);
    input.setFocus("single-line");
    expect(input.isManaged()).toBe(false);
    input.setFocus("multiline");
    expect(input.isManaged()).toBe(true);
    input.setFocus("none");
    expect(input.isManaged()).toBe(false);
  });

  test("显式接管与释放，焦点离开时自动释放", () => {
    const input = createManagedInput();
    input.setFocus("single-line");
    const release = input.takeOver();
    expect(input.isManaged()).toBe(true);
    release();
    expect(input.isManaged()).toBe(false);
    input.takeOver();
    input.setFocus("none");
    expect(input.isManaged()).toBe(false);
  });

  test("模态暂停底层输入，恢复后重新接管", () => {
    const input = createManagedInput();
    input.setFocus("multiline");
    const resume = input.pause();
    expect(input.isPaused()).toBe(true);
    expect(input.isManaged()).toBe(false);
    resume();
    expect(input.isPaused()).toBe(false);
    expect(input.isManaged()).toBe(true);
  });

  test("模态控制器保存并恢复焦点，支持嵌套", () => {
    const focus = createFocusController();
    focus.setFocus("multiline");
    const first = focus.pushModal({ id: "dialog-1" });
    expect(focus.isPaused()).toBe(true);
    expect(focus.isManaged()).toBe(false);
    const second = focus.pushModal({ id: "dialog-2" });
    expect(focus.scopes.scopes().map((scope) => scope.id)).toEqual(["dialog-1", "dialog-2"]);
    second();
    expect(focus.scopes.scopes().map((scope) => scope.id)).toEqual(["dialog-1"]);
    expect(focus.isPaused()).toBe(true);
    first();
    expect(focus.isPaused()).toBe(false);
    expect(focus.isManaged()).toBe(true);
    expect(focus.focusKind()).toBe("multiline");
  });

  test("状态变化可订阅，退订后不再通知", () => {
    const input = createManagedInput();
    let count = 0;
    const off = input.onChange(() => { count += 1; });
    input.setFocus("multiline");
    expect(count).toBe(1);
    off();
    input.setFocus("none");
    expect(count).toBe(1);
  });
});
