import { describe, expect, test } from "bun:test";
import {
  PANEL_MIN_WIDTH,
  PARALLEL_MIN_WIDTH,
  clampPanelWidth,
  closePanel,
  closedPanel,
  defaultPanelWidth,
  editorMuted,
  focusForClick,
  isDoubleClick,
  openPanel,
  panelPresentation,
  resizePanel,
  separatorPosition,
  setPresentation,
  toggleFocus,
} from "./panel";

describe("T-35 右栏、终端与全屏", () => {
  test("P-02 宽度不足 108 列强制全屏", () => {
    expect(panelPresentation(PARALLEL_MIN_WIDTH - 1, "parallel")).toBe("fullscreen");
    expect(panelPresentation(PARALLEL_MIN_WIDTH, "parallel")).toBe("parallel");
    expect(panelPresentation(200, "fullscreen")).toBe("fullscreen");
  });

  test("P-05 面板宽度至少 24、最多半屏并给会话留 44 列", () => {
    expect(clampPanelWidth(10, 160)).toBe(PANEL_MIN_WIDTH);
    expect(clampPanelWidth(100, 160)).toBe(80);
    expect(clampPanelWidth(100, 100)).toBe(50);
    expect(clampPanelWidth(100, 60)).toBe(30);
    expect(defaultPanelWidth(160)).toBe(80);
  });

  test("P-01/P-08 打开一种面板会替换另一种，关闭后焦点回会话", () => {
    const terminal = openPanel(closedPanel(), "terminal", 160);
    expect(terminal.kind).toBe("terminal");
    const plugin = openPanel(terminal, "plugin", 160);
    expect(plugin.kind).toBe("plugin");
    const focused = toggleFocus(plugin);
    expect(focused.focus).toBe("right");
    expect(editorMuted(focused)).toBe(true);
    const closed = closePanel();
    expect(closed.kind).toBe("none");
    expect(closed.focus).toBe("session");
    expect(editorMuted(closed)).toBe(false);
  });

  test("F-01 全屏时焦点固定在右栏，并排时才可左右切换", () => {
    const full = openPanel(closedPanel(), "plugin", 80);
    expect(full.presentation).toBe("fullscreen");
    expect(full.focus).toBe("right");
    expect(toggleFocus(full).focus).toBe("right");
    const parallel = openPanel(closedPanel(), "plugin", 160);
    expect(parallel.focus).toBe("session");
    expect(toggleFocus(parallel).focus).toBe("right");
    expect(toggleFocus(toggleFocus(parallel)).focus).toBe("session");
  });

  test("P-03 切回并排需要宽度条件", () => {
    const full = openPanel(closedPanel(), "plugin", 80);
    expect(setPresentation(full, "parallel", 80).presentation).toBe("fullscreen");
    const wide = setPresentation(full, "parallel", 160);
    expect(wide.presentation).toBe("parallel");
    expect(wide.focus).toBe("right");
  });

  test("P-06 300ms 内两次点击视为双击，分隔条位置随宽度", () => {
    expect(isDoubleClick(350, 100)).toBe(true);
    expect(isDoubleClick(700, 250)).toBe(false);
    expect(isDoubleClick(100, undefined)).toBe(false);
    expect(separatorPosition(160, 80)).toBe(78);
    expect(resizePanel(openPanel(closedPanel(), "plugin", 160), 10, 160).width).toBe(PANEL_MIN_WIDTH);
  });

  test("F-03 点击右栏或会话区改变焦点", () => {
    const panel = openPanel(closedPanel(), "plugin", 160);
    expect(focusForClick(panel, "right").focus).toBe("right");
    expect(focusForClick(focusForClick(panel, "right"), "session").focus).toBe("session");
    expect(focusForClick(closedPanel(), "right").focus).toBe("session");
  });
});
