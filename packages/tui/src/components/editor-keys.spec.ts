import { describe, expect, test } from "bun:test";
import {
  formatPromptKey,
  resolvePromptEditAction,
  runPromptEditAction,
  type PromptEditAction,
  type PromptKeyEvent,
} from "./editor-keys";

const MATRIX: readonly (readonly [PromptKeyEvent, PromptEditAction])[] = [
  [{ name: "left" }, "move-left"],
  [{ name: "b", ctrl: true }, "move-left"],
  [{ name: "right" }, "move-right"],
  [{ name: "f", ctrl: true }, "move-right"],
  [{ name: "up" }, "move-up"],
  [{ name: "down" }, "move-down"],
  [{ name: "left", shift: true }, "select-left"],
  [{ name: "right", shift: true }, "select-right"],
  [{ name: "up", shift: true }, "select-up"],
  [{ name: "down", shift: true }, "select-down"],
  [{ name: "a", ctrl: true }, "line-home"],
  [{ name: "e", ctrl: true }, "line-end"],
  [{ name: "a", ctrl: true, shift: true }, "select-line-home"],
  [{ name: "e", ctrl: true, shift: true }, "select-line-end"],
  [{ name: "a", meta: true }, "visual-line-home"],
  [{ name: "e", meta: true }, "visual-line-end"],
  [{ name: "a", meta: true, shift: true }, "select-visual-line-home"],
  [{ name: "e", meta: true, shift: true }, "select-visual-line-end"],
  [{ name: "home", shift: true }, "select-buffer-home"],
  [{ name: "end", shift: true }, "select-buffer-end"],
  [{ name: "d", ctrl: true, shift: true }, "delete-line"],
  [{ name: "k", ctrl: true }, "delete-to-line-end"],
  [{ name: "u", ctrl: true }, "delete-to-line-start"],
  [{ name: "backspace" }, "backspace"],
  [{ name: "backspace", shift: true }, "backspace"],
  [{ name: "d", ctrl: true }, "delete"],
  [{ name: "delete" }, "delete"],
  [{ name: "delete", shift: true }, "delete"],
  [{ name: "-", ctrl: true }, "undo"],
  [{ name: "z", super: true }, "undo"],
  [{ name: "z", ctrl: true }, "undo"],
  [{ name: ".", ctrl: true }, "redo"],
  [{ name: "z", super: true, shift: true }, "redo"],
  [{ name: "f", meta: true }, "word-forward"],
  [{ name: "right", meta: true }, "word-forward"],
  [{ name: "right", ctrl: true }, "word-forward"],
  [{ name: "b", meta: true }, "word-backward"],
  [{ name: "left", meta: true }, "word-backward"],
  [{ name: "left", ctrl: true }, "word-backward"],
  [{ name: "f", meta: true, shift: true }, "select-word-forward"],
  [{ name: "right", meta: true, shift: true }, "select-word-forward"],
  [{ name: "b", meta: true, shift: true }, "select-word-backward"],
  [{ name: "left", meta: true, shift: true }, "select-word-backward"],
  [{ name: "d", meta: true }, "delete-word-forward"],
  [{ name: "delete", meta: true }, "delete-word-forward"],
  [{ name: "delete", ctrl: true }, "delete-word-forward"],
  [{ name: "w", ctrl: true }, "delete-word-backward"],
  [{ name: "backspace", ctrl: true }, "delete-word-backward"],
  [{ name: "backspace", meta: true }, "delete-word-backward"],
  [{ name: "a", super: true }, "select-all"],
];

describe("T-21 托管编辑键表", () => {
  test("逐键矩阵：每个声明键解析到唯一动作", () => {
    const seen = new Map<string, PromptEditAction>();
    for (const [event, action] of MATRIX) {
      const chord = formatPromptKey({
        name: event.name.toLowerCase(),
        ctrl: event.ctrl === true,
        shift: event.shift === true,
        alt: event.meta === true || event.option === true,
        super: event.super === true,
        hyper: event.hyper === true,
      });
      expect(seen.has(chord)).toBe(false);
      seen.set(chord, action);
      expect(resolvePromptEditAction(event)).toBe(action);
    }
    expect(seen.size).toBe(MATRIX.length);
    expect(MATRIX.length).toBeGreaterThanOrEqual(50);
  });

  test("归一化：option 折叠为 alt，大写字母折叠为 shift，别名、释放与 IME", () => {
    expect(resolvePromptEditAction({ name: "f", option: true })).toBe("word-forward");
    expect(resolvePromptEditAction({ name: "F", meta: true })).toBe("select-word-forward");
    expect(resolvePromptEditAction({ name: "D", ctrl: true, shift: true })).toBe("delete-line");
    expect(resolvePromptEditAction({ name: "del" })).toBe("delete");
    expect(resolvePromptEditAction({ name: "left", eventType: "release" })).toBeNull();
    expect(resolvePromptEditAction({ name: "left", isComposing: true })).toBeNull();
    expect(resolvePromptEditAction({ name: "x", ctrl: true, meta: true })).toBeNull();
    expect(resolvePromptEditAction({ name: "a" })).toBeNull();
  });

  test("动作分发：每个动作只调用对应的控件能力并携带选择标记", () => {
    const calls: string[] = [];
    const area = {
      moveCursorLeft(options?: { select?: boolean }) { calls.push(`move-left:${options?.select === true}`); return true; },
      moveCursorRight(options?: { select?: boolean }) { calls.push(`move-right:${options?.select === true}`); return true; },
      moveCursorUp(options?: { select?: boolean }) { calls.push(`move-up:${options?.select === true}`); return true; },
      moveCursorDown(options?: { select?: boolean }) { calls.push(`move-down:${options?.select === true}`); return true; },
      gotoLineHome(options?: { select?: boolean }) { calls.push(`line-home:${options?.select === true}`); return true; },
      gotoLineEnd(options?: { select?: boolean }) { calls.push(`line-end:${options?.select === true}`); return true; },
      gotoVisualLineHome(options?: { select?: boolean }) { calls.push(`visual-home:${options?.select === true}`); return true; },
      gotoVisualLineEnd(options?: { select?: boolean }) { calls.push(`visual-end:${options?.select === true}`); return true; },
      gotoBufferHome(options?: { select?: boolean }) { calls.push(`buffer-home:${options?.select === true}`); return true; },
      gotoBufferEnd(options?: { select?: boolean }) { calls.push(`buffer-end:${options?.select === true}`); return true; },
      deleteLine() { calls.push("delete-line"); return true; },
      deleteToLineEnd() { calls.push("delete-to-end"); return true; },
      deleteToLineStart() { calls.push("delete-to-start"); return true; },
      deleteCharBackward() { calls.push("backspace"); return true; },
      deleteChar() { calls.push("delete"); return true; },
      undo() { calls.push("undo"); return true; },
      redo() { calls.push("redo"); return true; },
      moveWordForward(options?: { select?: boolean }) { calls.push(`word-forward:${options?.select === true}`); return true; },
      moveWordBackward(options?: { select?: boolean }) { calls.push(`word-backward:${options?.select === true}`); return true; },
      deleteWordForward() { calls.push("delete-word-forward"); return true; },
      deleteWordBackward() { calls.push("delete-word-backward"); return true; },
      selectAll() { calls.push("select-all"); return true; },
    };
    const actions = new Set<PromptEditAction>(MATRIX.map(([, action]) => action));
    for (const action of actions) {
      expect(runPromptEditAction(area, action)).toBe(true);
    }
    expect(calls).toContain("move-left:false");
    expect(calls).toContain("move-left:true");
    expect(calls).toContain("visual-home:false");
    expect(calls).toContain("visual-home:true");
    expect(calls).toContain("buffer-end:true");
    expect(calls).toContain("delete-word-backward");
    expect(calls).toContain("select-all");
    expect(runPromptEditAction({}, "move-left")).toBe(false);
  });
});
