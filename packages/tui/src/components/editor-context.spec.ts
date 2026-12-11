import { describe, expect, test } from "bun:test";
import { createEditorContextStore, formatSelectionContext } from "./editor-context";

describe("T-24 编辑器选区上下文", () => {
  test("格式化：单行只显示一个行号，跨行显示范围，多段追加 +N，过长按字素截断", () => {
    expect(formatSelectionContext(null)).toBe("");
    expect(formatSelectionContext({ file: "src/a.ts", startLine: 3 })).toBe("src/a.ts:3");
    expect(formatSelectionContext({ file: "src/a.ts", startLine: 3, endLine: 3 })).toBe("src/a.ts:3");
    expect(formatSelectionContext({ file: "src/a.ts", startLine: 3, endLine: 8 })).toBe("src/a.ts:3-8");
    expect(formatSelectionContext({ file: "src/a.ts", startLine: 3, endLine: 8, segments: 3 })).toBe("src/a.ts:3-8 +2");
    expect(formatSelectionContext({ file: "很长的目录/文件名.ts", startLine: 1 }, 8).length).toBeLessThanOrEqual(8);
  });

  test("移除后同一选区不再出现，选区变化后重新出现", () => {
    const store = createEditorContextStore();
    const first = { file: "src/a.ts", startLine: 3, endLine: 5 };
    expect(store.accept(first)).toEqual(first);
    store.clear();
    expect(store.current()).toBeNull();
    expect(store.accept(first)).toBeNull();
    expect(store.accept({ ...first, startLine: 4 })).toEqual({ ...first, startLine: 4 });
    store.set({ file: "src/b.ts", startLine: 1 });
    expect(store.current()).toEqual({ file: "src/b.ts", startLine: 1 });
  });
});
