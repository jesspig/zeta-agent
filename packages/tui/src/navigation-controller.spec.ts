import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createNavigationController } from "./navigation-controller";

const noop = (): void => {};

function makeController(overrides: { isHome?: () => boolean; home?: () => void } = {}) {
  return createNavigationController({
    width: () => 100,
    height: () => 30,
    isHome: overrides.isHome ?? (() => false),
    sessionKey: () => "s1",
    sessionTitle: () => "会话甲",
    onExit: noop,
    onNewSession: noop,
    onOpenModel: noop,
    onOpenTheme: noop,
    onOpenHelp: noop,
    onOpenPalette: noop,
    onHome: overrides.home ?? noop,
    onSession: noop,
  });
}

describe("T-34/T-36 导航控制器", () => {
  test("进入会话路由后开标签，关闭最后一个标签回首页", async () => {
    let homeCalls = 0;
    const holder: { controller?: ReturnType<typeof makeController>; dispose?: () => void } = {};
    createRoot((dispose) => {
      holder.controller = makeController({ home: () => { homeCalls += 1; } });
      holder.dispose = dispose;
    });
    await Promise.resolve();
    const controller = holder.controller as ReturnType<typeof makeController>;
    expect(controller.tabState().tabs.map((tab) => tab.id)).toEqual(["s1"]);
    controller.tabBarProps().onClose?.("s1");
    expect(homeCalls).toBe(1);
    holder.dispose?.();
  });

  test("首页不开标签", async () => {
    const controller = createRoot((dispose) => {
      const created = makeController({ isHome: () => true });
      dispose();
      return created;
    });
    await Promise.resolve();
    expect(controller.tabState().tabs).toEqual([]);
  });

  test("leader 前缀产生 which-key 候选，下一次按键即清除", () => {
    createRoot((dispose) => {
      const controller = makeController();
      expect(controller.whichKeyProps()).toBeUndefined();
      controller.noteKey("ctrl+x");
      const pending = controller.whichKeyProps();
      expect(pending?.prefix).toBe("ctrl+x");
      expect((pending?.entries.length ?? 0)).toBeGreaterThan(0);
      controller.noteKey("w");
      expect(controller.whichKeyProps()).toBeUndefined();
      dispose();
    });
  });
});
