import { describe, expect, test } from "bun:test";
import {
  HORIZONTAL_TAB_IDEAL_WIDTH,
  HORIZONTAL_TAB_MAX_WIDTH,
  HORIZONTAL_TAB_MIN_WIDTH,
  VERTICAL_TAB_SESSION_MIN_WIDTH,
  VERTICAL_TAB_DEFAULT_WIDTH,
  VERTICAL_TAB_MAX_WIDTH,
  VERTICAL_TAB_MIN_WIDTH,
  clampVerticalTabWidth,
  createTabStore,
  horizontalTabWidth,
  indicatorFor,
  scopeTabs,
  spinnerFrame,
  tabBarVisible,
  tabOrientation,
  tabOverflow,
  truncateTabTitle,
  unreadRetryDelay,
  type TabInfo,
} from "./tabs";

const tab = (id: string, patch: Partial<TabInfo> = {}): TabInfo => ({ id, title: id, ...patch });

describe("T-34 标签状态机", () => {
  test("B-01 打开去重并激活，关闭当前优先右邻再左邻，最后回首页", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.open(tab("b"));
    store.open(tab("c"));
    store.open(tab("a"));
    expect(store.tabs().map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(store.activeId()).toBe("a");

    const closed = store.close("a");
    expect(closed.wentHome).toBe(false);
    expect(closed.activeId).toBe("b");

    store.close("b");
    expect(store.activeId()).toBe("c");
    const last = store.close("c");
    expect(last.wentHome).toBe(true);
    expect(store.activeId()).toBeUndefined();
  });

  test("B-08 重开恢复原序号并跳过已打开条目，栈上限 25", () => {
    const store = createTabStore();
    for (let index = 0; index < 30; index += 1) store.open(tab(String(index)));
    for (let index = 0; index < 30; index += 1) store.close(String(index));
    expect(store.state().recentClosed.length).toBe(25);
    store.open(tab("a"));
    store.open(tab("b"));
    const reopened = store.reopen();
    expect(reopened?.id).toBe("29");
    expect(store.tabs().findIndex((entry) => entry.id === "29")).toBe(0);
    store.open(tab("29"));
    expect(store.reopen()?.id).toBe("28");
    expect(store.reopen("missing")).toBeUndefined();
  });

  test("B-08 重开回到原序号", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.open(tab("b"));
    store.open(tab("c"));
    store.close("b");
    expect(store.reopen()?.id).toBe("b");
    expect(store.tabs().map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  test("B-09 重命名：空标题回退自动生成", () => {
    const store = createTabStore({ autoTitle: (id) => "自动-" + id });
    store.open(tab("s1", { title: "旧标题" }));
    store.rename("s1", "  新标题  ");
    expect(store.tabs()[0]?.title).toBe("新标题");
    store.rename("s1", "   ");
    expect(store.tabs()[0]?.title).toBe("自动-s1");
    expect(store.tabs()[0]?.renaming).toBe(false);
  });

  test("B-02/B-04 循环切换与序号选择，越界无效果", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.open(tab("b"));
    store.open(tab("c"));
    expect(store.cycle(1)?.id).toBe("a");
    expect(store.cycle(-1)?.id).toBe("c");
    expect(store.selectIndex(1)?.id).toBe("b");
    expect(store.selectIndex(9)).toBeUndefined();
    expect(store.activeId()).toBe("b");
  });

  test("B-03 未读或关注优先，无匹配不动", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.open(tab("b"));
    store.open(tab("c"));
    store.activate("a");
    store.update("c", { unread: true });
    expect(store.nextUnread(1)?.id).toBe("c");
    expect(store.nextUnread(1)?.id).toBe("c");
    store.update("c", { unread: false });
    expect(store.nextUnread(1)).toBeUndefined();
  });

  test("B-05 快速切换按最近会话槽位", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.open(tab("b"));
    expect(store.quickSwitch(2, ["b", "a"])?.id).toBe("a");
    expect(store.quickSwitch(9, ["b", "a"])).toBeUndefined();
    expect(store.quickSwitch(0, ["b"])).toBeUndefined();
  });

  test("B-10/B-11 未读：当前标签不标未读，可回写已读", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.open(tab("b"));
    expect(store.markUnread("b")).toBe(false);
    expect(store.markUnread("a")).toBe(true);
    expect(store.unreadCount()).toBe(1);
    expect(store.markRead("a")).toBe(true);
    expect(store.markRead("a")).toBe(false);
  });

  test("B-15 拖拽重排后提交顺序并激活源标签", () => {
    const store = createTabStore();
    for (const id of ["a", "b", "c", "d"]) store.open(tab(id));
    expect(store.move("a", 2)).toBe(true);
    expect(store.tabs().map((entry) => entry.id)).toEqual(["b", "c", "a", "d"]);
    expect(store.activeId()).toBe("a");
    expect(store.move("a", 99)).toBe(true);
    expect(store.tabs().map((entry) => entry.id)).toEqual(["b", "c", "d", "a"]);
    expect(store.move("missing", 0)).toBe(false);
  });

  test("B-13 关注标记优先于忙碌与未读", () => {
    const store = createTabStore();
    store.open(tab("a"));
    store.update("a", { busy: true });
    store.update("a", { unread: true });
    expect(indicatorFor(store.tabs()[0] as TabInfo, 0)).toBe("*");
    store.update("a", { attention: true });
    expect(indicatorFor(store.tabs()[0] as TabInfo, 0)).toBe("!");
    expect(indicatorFor(store.tabs()[0] as TabInfo, 0, "index")).toBe("1");
  });
});

describe("T-34 标签布局", () => {
  test("L-02 竖向标签需要标签宽加 64 列", () => {
    expect(tabOrientation(VERTICAL_TAB_DEFAULT_WIDTH + VERTICAL_TAB_SESSION_MIN_WIDTH - 1)).toBe("horizontal");
    expect(tabOrientation(VERTICAL_TAB_DEFAULT_WIDTH + VERTICAL_TAB_SESSION_MIN_WIDTH)).toBe("vertical");
  });

  test("L-04 竖向宽度钳制在 5..72 且给会话留 44 列", () => {
    expect(clampVerticalTabWidth(1, 200)).toBe(VERTICAL_TAB_MIN_WIDTH);
    expect(clampVerticalTabWidth(999, 200)).toBe(VERTICAL_TAB_MAX_WIDTH);
    expect(clampVerticalTabWidth(50, 100)).toBe(50);
    expect(clampVerticalTabWidth(42, 60)).toBe(VERTICAL_TAB_MIN_WIDTH + 11);
  });

  test("L-03 横向标签宽度最小/理想/最大", () => {
    expect(horizontalTabWidth(400, 1)).toBe(HORIZONTAL_TAB_MAX_WIDTH);
    expect(horizontalTabWidth(44, 2)).toBe(HORIZONTAL_TAB_IDEAL_WIDTH);
    expect(horizontalTabWidth(8, 4)).toBe(HORIZONTAL_TAB_MIN_WIDTH);
    expect(horizontalTabWidth(10, 0)).toBe(HORIZONTAL_TAB_IDEAL_WIDTH);
  });

  test("L-01 标签栏可见性：无标签、全屏、插件页与关闭模式隐藏", () => {
    expect(tabBarVisible({ mode: "auto", tabCount: 0 })).toBe(false);
    expect(tabBarVisible({ mode: "auto", tabCount: 2, fullscreen: true })).toBe(false);
    expect(tabBarVisible({ mode: "auto", tabCount: 2, pluginPage: true })).toBe(false);
    expect(tabBarVisible({ mode: "off", tabCount: 2 })).toBe(false);
    expect(tabBarVisible({ mode: "on", tabCount: 2 })).toBe(true);
  });

  test("全局/目录作用域只影响标签投影", () => {
    const list = [tab("a", { directory: "/x" }), tab("b", { directory: "/y" }), tab("c")];
    expect(scopeTabs(list, "global", "/x").map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(scopeTabs(list, "directory", "/x").map((entry) => entry.id)).toEqual(["a", "c"]);
  });

  test("L-07 溢出数量与容量", () => {
    expect(tabOverflow(80, 20, 7)).toEqual({ capacity: 4, hidden: 3, visible: 4 });
    expect(tabOverflow(10, 20, 2)).toEqual({ capacity: 0, hidden: 2, visible: 0 });
  });

  test("B-11 未读回写退避 250ms 起封顶 5s，旋转帧 80ms", () => {
    expect(unreadRetryDelay(0)).toBe(250);
    expect(unreadRetryDelay(1)).toBe(500);
    expect(unreadRetryDelay(10)).toBe(5000);
    expect(spinnerFrame(0)).toBe(spinnerFrame(0));
    expect(spinnerFrame(0)).not.toBe(spinnerFrame(80));
    expect(spinnerFrame(800)).toBe(spinnerFrame(0));
  });

  test("标题截断保留省略号", () => {
    expect(truncateTabTitle("abcdef", 4)).toBe("abc…");
    expect(truncateTabTitle("abc", 4)).toBe("abc");
    expect(truncateTabTitle("abc", 1)).toBe("…");
    expect(truncateTabTitle("abc", 0)).toBe("");
  });
});
