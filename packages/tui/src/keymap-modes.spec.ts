import { describe, expect, test } from "bun:test";
import { createModeStack } from "./keymap-modes";

describe("T-16 模式栈", () => {
  test("初始模式为 base，压栈后栈顶生效，弹出幂等", async () => {
    const stack = createModeStack();
    expect(stack.current()).toBe("base");
    const pop = stack.push("dialog");
    await Promise.resolve();
    expect(stack.current()).toBe("dialog");
    pop();
    expect(stack.current()).toBe("base");
    pop();
    expect(stack.current()).toBe("base");
    expect(stack.entries()).toHaveLength(0);
  });

  test("同一模式可压入多次，每次独立弹出", () => {
    const stack = createModeStack();
    const first = stack.push("menu");
    const second = stack.push("menu");
    expect(stack.entries()).toHaveLength(2);
    second();
    expect(stack.entries()).toHaveLength(1);
    first();
    expect(stack.entries()).toHaveLength(0);
    expect(stack.has("menu")).toBe(false);
  });

  test("非活动模式保留位置且不阻塞其他模式", () => {
    const stack = createModeStack();
    let menuActive = false;
    stack.push("menu", () => menuActive);
    const popDialog = stack.push("dialog");
    expect(stack.current()).toBe("dialog");
    menuActive = true;
    expect(stack.current()).toBe("dialog");
    expect(stack.entries().map((entry) => entry.mode)).toEqual(["menu", "dialog"]);
    popDialog();
    expect(stack.current()).toBe("menu");
  });

  test("只比较栈顶活动模式：较旧的活动模式不生效", () => {
    const stack = createModeStack();
    stack.push("base-like");
    stack.push("dialog", () => false);
    expect(stack.current()).toBe("base-like");
  });
});
