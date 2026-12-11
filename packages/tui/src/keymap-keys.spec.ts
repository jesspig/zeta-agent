import { describe, expect, test } from "bun:test";
import {
  formatKeyStroke,
  isKnownKeyName,
  KeymapKeyError,
  normalizeKeyName,
  normalizeSequenceString,
  parseChord,
  splitBindingAlternatives,
  toKeyStrokeInput,
} from "./keymap-keys";

describe("键名归一化与校验", () => {
  test("序列字符串：leader 占位、空白分隔与大小写保留", () => {
    expect(normalizeSequenceString("leader+q")).toBe("<leader>q");
    expect(normalizeSequenceString("g g")).toBe("gg");
    expect(normalizeSequenceString("ctrl+x q")).toBe("ctrl+xq");
    expect(normalizeSequenceString("  ")).toBe("");
  });

  test("逗号分隔的替代序列忽略空片段", () => {
    expect(splitBindingAlternatives("a,, b ,")).toEqual(["a", "b"]);
  });

  test("和弦解析：修饰键别名、去重与合法性", () => {
    expect(parseChord("CTRL+Shift+a")).toEqual({ modifiers: ["ctrl", "shift"], key: "a" });
    expect(parseChord("alt+enter")).toEqual({ modifiers: ["meta"], key: "return" });
    expect(parseChord("ctrl+ctrl+x").modifiers).toEqual(["ctrl"]);
    expect(() => parseChord("ctrl+nope")).toThrow(/nope/);
    expect(() => parseChord("a+b")).toThrow(/一次只能声明一个非修饰键/);
    expect(() => parseChord("ctrl+")).toThrow(/空片段/);
  });

  test("已知键名：字母、标点、命名键与别名", () => {
    expect(isKnownKeyName("a")).toBe(true);
    expect(isKnownKeyName(":")).toBe(true);
    expect(isKnownKeyName("escape")).toBe(true);
    expect(isKnownKeyName("esc")).toBe(true);
    expect(isKnownKeyName("f12")).toBe(true);
    expect(isKnownKeyName("nope")).toBe(false);
    expect(normalizeKeyName("PgUp")).toBe("pageup");
  });

  test("展示格式：修饰键固定顺序、方向符号与 meta 显示为 alt", () => {
    expect(formatKeyStroke({ name: "a", ctrl: true, shift: true, meta: true, super: true })).toBe("ctrl+shift+alt+super+a");
    expect(formatKeyStroke({ name: "up" })).toBe("↑");
    expect(formatKeyStroke({ name: "pageup" })).toBe("pgup");
    expect(formatKeyStroke({ name: "delete" })).toBe("del");
    expect(formatKeyStroke({ name: "return" })).toBe("enter");
  });

  test("键描述对象只保留已知修饰键", () => {
    expect(toKeyStrokeInput({ name: "A", ctrl: true, shift: true })).toEqual({ name: "a", ctrl: true, shift: true });
  });

  test("错误携带键名与错误码", () => {
    try {
      parseChord("ctrl+bogus");
      throw new Error("应当抛错");
    } catch (error) {
      expect(error).toBeInstanceOf(KeymapKeyError);
      expect((error as KeymapKeyError).code).toBe("INVALID_BINDING");
      expect((error as KeymapKeyError).key).toBe("ctrl+bogus");
    }
  });
});
