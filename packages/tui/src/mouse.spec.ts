import { describe, expect, test } from "bun:test";
import {
  createDoubleClickTracker,
  createMouseController,
  MOUSE_REGIONS,
  mouseRegion,
  scrollTarget,
  type MouseOutput,
} from "./mouse";
import type { CopyMode } from "./platform";

const P = { x: 5, y: 5 };
const FAR = { x: 40, y: 20 };

function kinds(events: readonly MouseOutput[]): string[] {
  return events.map((event) => event.kind);
}

type LeftExpectation = "click" | "backdrop-close" | "selection" | "none";
type RightExpectation = "menu" | "copy" | "none";
type DragExpectation = "drag" | "selection" | "none";

interface Expectation {
  readonly left: LeftExpectation;
  readonly right: RightExpectation;
  readonly middle: boolean;
  readonly drag: DragExpectation;
  readonly hover: boolean;
  readonly scroll: string | "none";
}

/** 人工登记的期望矩阵：每个区域一行，不从 MOUSE_REGIONS 的能力字段推导。 */
const EXPECTED: Readonly<Record<string, Expectation>> = {
  shell: { left: "none", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
  session: { left: "none", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
  "session-dock": { left: "none", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
  "tab-strip": { left: "none", right: "none", middle: false, drag: "none", hover: false, scroll: "tab-strip" },
  tab: { left: "click", right: "menu", middle: true, drag: "drag", hover: true, scroll: "tab-strip" },
  "tab-close": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "tab-strip" },
  "new-tab": { left: "click", right: "menu", middle: false, drag: "none", hover: true, scroll: "tab-strip" },
  "tab-search": { left: "click", right: "none", middle: false, drag: "none", hover: true, scroll: "tab-strip" },
  "tab-separator": { left: "none", right: "none", middle: false, drag: "drag", hover: true, scroll: "tab-strip" },
  "tab-menu": { left: "none", right: "none", middle: false, drag: "none", hover: false, scroll: "tab-menu" },
  "tab-menu-item": { left: "click", right: "none", middle: false, drag: "none", hover: true, scroll: "tab-menu" },
  transcript: { left: "selection", right: "none", middle: false, drag: "selection", hover: false, scroll: "transcript" },
  "user-message": { left: "click", right: "copy", middle: false, drag: "none", hover: true, scroll: "transcript" },
  "group-header": { left: "click", right: "copy", middle: false, drag: "none", hover: true, scroll: "transcript" },
  "tool-row": { left: "click", right: "copy", middle: false, drag: "none", hover: true, scroll: "transcript" },
  "thinking-header": { left: "click", right: "copy", middle: false, drag: "none", hover: false, scroll: "transcript" },
  "revert-banner": { left: "click", right: "copy", middle: false, drag: "none", hover: true, scroll: "transcript" },
  "queue-bar": { left: "click", right: "copy", middle: false, drag: "none", hover: true, scroll: "transcript" },
  "jump-latest": { left: "click", right: "none", middle: false, drag: "none", hover: true, scroll: "transcript" },
  editor: { left: "click", right: "copy", middle: false, drag: "drag", hover: false, scroll: "none" },
  "image-thumbnail": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
  "more-images": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
  backdrop: { left: "backdrop-close", right: "copy", middle: false, drag: "none", hover: false, scroll: "none" },
  dialog: { left: "none", right: "none", middle: false, drag: "none", hover: false, scroll: "dialog" },
  "dialog-item": { left: "click", right: "none", middle: false, drag: "none", hover: true, scroll: "dialog" },
  "dialog-close": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "dialog" },
  "image-prev": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "dialog" },
  "image-next": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "dialog" },
  splitter: { left: "none", right: "none", middle: false, drag: "drag", hover: true, scroll: "none" },
  sidebar: { left: "click", right: "copy", middle: false, drag: "none", hover: true, scroll: "sidebar" },
  "drawer-mask": { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
  terminal: { left: "click", right: "none", middle: true, drag: "drag", hover: true, scroll: "terminal" },
  toast: { left: "click", right: "none", middle: false, drag: "none", hover: false, scroll: "none" },
};

function controller(copyMode: CopyMode = "manual") {
  return createMouseController({ copyMode: () => copyMode });
}

describe("鼠标区域登记", () => {
  test("区域 id 唯一、父区域存在，且期望矩阵完整", () => {
    const ids = new Set<string>();
    for (const region of MOUSE_REGIONS) {
      expect(ids.has(region.id)).toBe(false);
      ids.add(region.id);
      if (region.parent !== undefined) expect(mouseRegion(region.parent)).toBeDefined();
    }
    expect([...ids].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  test("每个可交互区域至少声明一种能力", () => {
    for (const region of MOUSE_REGIONS) {
      const caps = [region.left, region.right, region.middle, region.drag, region.hover, region.selection, region.scrollable];
      if (region.id === "shell" || region.id === "session" || region.id === "session-dock") {
        expect(caps.every((value) => value === undefined)).toBe(true);
      } else {
        expect(caps.some((value) => value !== undefined && value !== false)).toBe(true);
      }
    }
  });

  test("滚轮沿父链路由到最内层可滚动区域", () => {
    expect(scrollTarget("tab-close")).toBe("tab-strip");
    expect(scrollTarget("dialog-item")).toBe("dialog");
    expect(scrollTarget("user-message")).toBe("transcript");
    expect(scrollTarget("image-thumbnail")).toBeUndefined();
    expect(scrollTarget(undefined)).toBeUndefined();
  });
});

describe("区域矩阵", () => {
  test("左键", () => {
    for (const region of MOUSE_REGIONS) {
      const expected = EXPECTED[region.id]?.left;
      const mouse = controller();
      const events = [...mouse.press(region.id, "left", P), ...mouse.release(region.id, P)];
      const names = kinds(events);
      if (expected === "click") expect(names).toContain("click");
      else if (expected === "backdrop-close") expect(names).toContain("backdrop-close");
      else if (expected === "selection") expect(names).toContain("selection-end");
      else {
        expect(names).not.toContain("click");
        expect(names).not.toContain("backdrop-close");
        expect(names).not.toContain("selection-end");
      }
    }
  });

  test("右键：菜单、复制选择或交给终端", () => {
    for (const region of MOUSE_REGIONS) {
      const expected = EXPECTED[region.id]?.right;
      const withoutSelection = controller();
      const plain = [...withoutSelection.press(region.id, "right", P), ...withoutSelection.release(region.id, P)];
      expect(kinds(plain)).not.toContain("copy-selection");
      if (expected === "menu") expect(kinds(plain)).toContain("context-menu");
      else expect(kinds(plain)).not.toContain("context-menu");

      const withSelection = controller("manual");
      withSelection.setSelection("选中文本");
      const copied = [...withSelection.press(region.id, "right", P), ...withSelection.release(region.id, P)];
      // 手动复制模式下，外壳任意区域的右键都优先复制选择；终端把右键交给内部程序。
      if (region.id !== "terminal") expect(kinds(copied)).toContain("copy-selection");
      else expect(kinds(copied)).not.toContain("copy-selection");
    }
  });

  test("中键只关闭标签或交给终端", () => {
    for (const region of MOUSE_REGIONS) {
      const expected = EXPECTED[region.id]?.middle ?? false;
      const events = controller().press(region.id, "middle", P);
      expect(kinds(events).includes("middle-click")).toBe(expected);
    }
  });

  test("拖拽：拖动捕获、文本选择或无", () => {
    for (const region of MOUSE_REGIONS) {
      const expected = EXPECTED[region.id]?.drag;
      const mouse = controller();
      const events = [...mouse.press(region.id, "left", P), ...mouse.move(FAR), ...mouse.release(region.id, FAR)];
      const names = kinds(events);
      if (expected === "drag") {
        expect(names).toContain("drag-move");
        expect(names).toContain("drag-end");
      } else if (expected === "selection") {
        expect(names).toContain("selection-update");
        expect(names).toContain("selection-end");
      } else {
        expect(names).not.toContain("drag-move");
        expect(names).not.toContain("selection-update");
      }
    }
  });

  test("悬停只产生视觉事件", () => {
    for (const region of MOUSE_REGIONS) {
      const expected = EXPECTED[region.id]?.hover ?? false;
      const events = controller().hover(region.id);
      expect(kinds(events).includes("hover")).toBe(expected);
      expect(kinds(events).every((kind) => kind === "hover")).toBe(true);
    }
  });

  test("滚轮路由或不可滚", () => {
    for (const region of MOUSE_REGIONS) {
      const expected = EXPECTED[region.id]?.scroll;
      const events = controller().scroll(region.id, "down");
      expect(events).toHaveLength(expected === undefined || expected === "none" ? 0 : 1);
      if (expected !== undefined && expected !== "none") {
        const event = events[0];
        expect(event?.kind).toBe("scroll");
        if (event?.kind === "scroll") {
          expect(event.region).toBe(expected);
          expect(event.direction).toBe("down");
        }
      }
    }
  });
});

describe("按下捕获与点击判定", () => {
  test("按下与松开属于不同区域不触发点击", () => {
    const mouse = controller();
    mouse.press("tab", "left", P);
    expect(kinds(mouse.release("new-tab", P))).not.toContain("click");
  });

  test("拖动在最先按下的目标上继续，松开落在其它区域不改变目标", () => {
    const mouse = controller();
    mouse.press("tab", "left", P);
    mouse.move(FAR);
    const end = mouse.release("new-tab", FAR);
    const dragEnd = end.find((event) => event.kind === "drag-end");
    expect(dragEnd).toBeDefined();
    if (dragEnd?.kind === "drag-end") {
      expect(dragEnd.region).toBe("tab");
      expect(dragEnd.drop).toBe("new-tab");
    }
    expect(kinds(end)).not.toContain("click");
  });

  test("一次拖动结束后的松开被抑制，下一次点击正常", () => {
    const mouse = controller();
    mouse.press("tab", "left", P);
    mouse.move(FAR);
    mouse.release("tab", FAR);
    expect(kinds([...mouse.press("tab", "left", P), ...mouse.release("tab", P)])).toContain("click");
  });

  test("没有拖动的松开才等于点击", () => {
    const mouse = controller();
    mouse.press("user-message", "left", P);
    expect(kinds(mouse.release("user-message", P))).toContain("click");
  });
});

describe("遮罩与选中复制", () => {
  test("只有遮罩内按下且遮罩内松开才关闭", () => {
    const inside = controller();
    inside.press("backdrop", "left", P);
    expect(kinds(inside.release("backdrop", P))).toContain("backdrop-close");

    const out = controller();
    out.press("backdrop", "left", P);
    expect(kinds(out.release("dialog", P))).not.toContain("backdrop-close");

    const into = controller();
    into.press("dialog", "left", P);
    expect(kinds(into.release("backdrop", P))).not.toContain("backdrop-close");
  });

  test("有选择时遮罩不关闭：选择即复制模式复制，手动物理模式清除", () => {
    const selection = controller("selection");
    selection.setSelection("选中文本");
    selection.press("backdrop", "left", P);
    const copied = selection.release("backdrop", P);
    expect(kinds(copied)).not.toContain("backdrop-close");
    expect(kinds(copied)).toContain("copy-selection");

    const manual = controller("manual");
    manual.setSelection("选中文本");
    manual.press("backdrop", "left", P);
    const cleared = manual.release("backdrop", P);
    expect(kinds(cleared)).not.toContain("backdrop-close");
    expect(kinds(cleared)).toContain("clear-selection");
  });

  test("选择即复制：拖动结束复制；手动模式不复制", () => {
    const selection = controller("selection");
    selection.setSelection("选中文本");
    selection.press("transcript", "left", P);
    selection.move(FAR);
    expect(kinds(selection.release("transcript", FAR))).toContain("copy-selection");

    const manual = controller("manual");
    manual.setSelection("选中文本");
    manual.press("transcript", "left", P);
    manual.move(FAR);
    const end = manual.release("transcript", FAR);
    expect(kinds(end)).not.toContain("copy-selection");
    const selectionEnd = end.find((event) => event.kind === "selection-end");
    if (selectionEnd?.kind === "selection-end") expect(selectionEnd.copied).toBe(false);
  });

  test("有选择时点击类动作让位", () => {
    const mouse = controller("manual");
    mouse.setSelection("选中文本");
    mouse.press("user-message", "left", P);
    expect(kinds(mouse.release("user-message", P))).not.toContain("click");
    mouse.press("group-header", "left", P);
    expect(kinds(mouse.release("group-header", P))).not.toContain("click");
  });
});

describe("分隔条与双击", () => {
  test("无移动的单击不改变宽度；拖动产生移动事件", () => {
    const mouse = controller();
    const click = [...mouse.press("splitter", "left", P), ...mouse.release("splitter", P)];
    expect(kinds(click)).not.toContain("drag-move");
    mouse.press("splitter", "left", P);
    expect(kinds(mouse.move(FAR))).toContain("drag-move");
    expect(kinds(mouse.release("splitter", FAR))).toContain("drag-end");
  });

  test("300 毫秒内第二次按下复位", () => {
    let now = 1000;
    const mouse = createMouseController({ now: () => now });
    mouse.press("splitter", "left", P);
    mouse.release("splitter", P);
    now += 200;
    expect(kinds(mouse.press("splitter", "left", P))).toContain("resize-reset");
    now += 500;
    expect(kinds(mouse.press("splitter", "left", P))).not.toContain("resize-reset");
  });

  test("双击计时器可独立使用", () => {
    let now = 0;
    const tracker = createDoubleClickTracker({ now: () => now });
    expect(tracker.click()).toBe(false);
    now = 100;
    expect(tracker.click()).toBe(true);
    now = 1000;
    expect(tracker.click()).toBe(false);
    tracker.reset();
    expect(tracker.click()).toBe(false);
  });
});

describe("开关与边界", () => {
  test("关闭鼠标捕获后所有区域不适用", () => {
    const mouse = createMouseController({ enabled: () => false });
    mouse.setSelection("选中文本");
    expect(mouse.press("tab", "left", P)).toEqual([]);
    expect(mouse.move(FAR)).toEqual([]);
    expect(mouse.release("tab", P)).toEqual([]);
    expect(mouse.scroll("transcript", "down")).toEqual([]);
    expect(mouse.hover("tab")).toEqual([]);
  });

  test("未登记区域被忽略", () => {
    const mouse = controller();
    expect(mouse.press("不存在", "left", P)).toEqual([]);
    expect(mouse.scroll("不存在", "down")).toEqual([]);
  });

  test("一次滚动事件最多触发一批", () => {
    const events = controller().scroll("transcript", "up");
    expect(events).toHaveLength(1);
  });

  test("终端右键不打开菜单，滚轮仍转发", () => {
    const mouse = controller("manual");
    mouse.setSelection("选中文本");
    expect(kinds([...mouse.press("terminal", "right", P), ...mouse.release("terminal", P)])).not.toContain("copy-selection");
    expect(kinds(mouse.scroll("terminal", "up"))).toContain("scroll");
  });

  test("重置清除按下与悬停状态", () => {
    const mouse = controller();
    mouse.press("tab", "left", P);
    mouse.hover("tab");
    mouse.reset();
    expect(mouse.pressed()).toBeUndefined();
    expect(mouse.hover("tab")).toHaveLength(1);
  });
});
