import { describe, expect, test } from "bun:test";
import { fuzzyScore } from "./completion";
import { createCommandPalette } from "./command-palette";

describe("T-09 补全与命令面板（IF-09）", () => {
  test("模糊匹配按分数排序", () => {
    expect(fuzzyScore("abc", "abc")).toBeGreaterThan(fuzzyScore("abc", "axc"));
    const ranked = ["axc", "abc", "a-b-c"].sort((a, b) => fuzzyScore("abc", b) - fuzzyScore("abc", a));
    expect(ranked[0]).toBe("abc");
  });

  test("命令面板过滤与选中", () => {
    const palette = createCommandPalette([
      { id: "help", title: "帮助" },
      { id: "clear", title: "清屏" },
      { id: "model", title: "模型" },
    ]);
    const filtered = palette.filter("清");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.id).toBe("clear");
    expect(palette.select("model")?.title).toBe("模型");
  });
});
