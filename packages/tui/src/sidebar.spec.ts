import { describe, expect, test } from "bun:test";
import {
  SIDEBAR_AUTO_MIN_WIDTH,
  SIDEBAR_WIDTH,
  escapeClosesSidebar,
  resolveSidebar,
  sidebarContent,
  toggleSectionCollapsed,
} from "./sidebar";

describe("T-35 侧栏显示与抽屉", () => {
  test("S-01 自动模式仅在宽度大于 120 列时内联", () => {
    expect(resolveSidebar({ mode: "auto", totalWidth: SIDEBAR_AUTO_MIN_WIDTH }).presentation).toBe("hidden");
    expect(resolveSidebar({ mode: "auto", totalWidth: SIDEBAR_AUTO_MIN_WIDTH + 1 })).toEqual({
      presentation: "inline",
      width: SIDEBAR_WIDTH,
      overlay: false,
      dimmed: false,
    });
  });

  test("S-03 手动打开但宽度不足时改为抽屉覆盖", () => {
    const layout = resolveSidebar({ mode: "on", totalWidth: 80 });
    expect(layout.presentation).toBe("drawer");
    expect(layout.overlay).toBe(true);
    expect(layout.dimmed).toBe(true);
    expect(resolveSidebar({ mode: "on", totalWidth: 160 }).presentation).toBe("inline");
    expect(resolveSidebar({ mode: "auto", totalWidth: 80, drawerOpen: true }).presentation).toBe("drawer");
  });

  test("S-01/S-07 关闭、子会话与右栏优先", () => {
    expect(resolveSidebar({ mode: "off", totalWidth: 200 }).presentation).toBe("hidden");
    expect(resolveSidebar({ mode: "auto", totalWidth: 200, isSubSession: true }).presentation).toBe("hidden");
    expect(resolveSidebar({ mode: "on", totalWidth: 200, rightPanelOpen: true }).presentation).toBe("hidden");
  });

  test("S-08 仅宽度不超过 120 列时转义关闭侧栏", () => {
    const drawer = resolveSidebar({ mode: "on", totalWidth: 80 });
    expect(escapeClosesSidebar(drawer, 80)).toBe(true);
    const inline = resolveSidebar({ mode: "on", totalWidth: 200 });
    expect(escapeClosesSidebar(inline, 200)).toBe(false);
  });

  test("S-04 内容顺序：标题、插件区、页脚", () => {
    const content = sidebarContent({
      sessionTitle: "会话甲",
      externalTools: { title: "外部工具", entries: ["工具一"] },
      todos: { title: "待办", entries: ["待办一", "待办二"] },
      usage: ["限额 10%"],
      cwd: "/repo",
      branch: "develop",
      height: 30,
    });
    expect(content.title.label).toBe("会话甲");
    expect(content.sections.map((section) => section.id)).toEqual(["tools", "todos", "usage"]);
    expect(content.footer.map((item) => item.id)).toEqual(["cwd", "branch"]);
  });

  test("S-05 超过两条折叠并显示计数摘要，可再次展开", () => {
    const content = sidebarContent({
      sessionTitle: "会话",
      todos: { title: "待办", entries: ["a", "b", "c"] },
      height: 30,
    });
    const section = content.sections[0];
    expect(section?.collapsed).toBe(true);
    expect(section?.summary).toBe("待办 (3)");
    expect(section?.items).toEqual([]);
    const expanded = toggleSectionCollapsed(content, "todos");
    expect(expanded.sections[0]?.collapsed).toBe(false);
    expect(expanded.sections[0]?.items).toEqual(["a", "b", "c"]);
    const collapsed = toggleSectionCollapsed(expanded, "todos");
    expect(collapsed.sections[0]?.summary).toBe("待办 (3)");
  });

  test("S-06 入门提示只在高度足够且无已连接提供者时出现", () => {
    expect(sidebarContent({ sessionTitle: "s", height: 22 }).intro).toBeDefined();
    expect(sidebarContent({ sessionTitle: "s", height: 21 }).intro).toBeUndefined();
    expect(sidebarContent({ sessionTitle: "s", height: 30, providers: ["p"] }).intro).toBeUndefined();
    expect(sidebarContent({ sessionTitle: "s", height: 30, introDismissed: true }).intro).toBeUndefined();
  });
});
