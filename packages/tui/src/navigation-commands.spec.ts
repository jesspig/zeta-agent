import { describe, expect, test } from "bun:test";
import { createNavigationFeature, type NavigationActions, type NavigationFlags } from "./navigation-commands";

function actions(): NavigationActions {
  const noop = (): void => {};
  return {
    exit: noop,
    newSession: noop,
    openModel: noop,
    openTheme: noop,
    openHelp: noop,
    openPalette: noop,
    nextTab: noop,
    prevTab: noop,
    nextUnread: noop,
    prevUnread: noop,
    closeTab: noop,
    reopenTab: noop,
    openTabMenu: noop,
    selectTab: noop,
    quickSwitch: noop,
    historyNext: noop,
    toggleSidebar: noop,
    closeSidebar: noop,
    togglePanelFocus: noop,
    closePanel: noop,
    toggleFullscreen: noop,
    openTerminal: noop,
  };
}

function flags(overrides: Partial<NavigationFlags> = {}): NavigationFlags {
  return {
    tabsEnabled: () => true,
    panelOpen: () => false,
    sidebarVisible: () => false,
    sessionActive: () => true,
    ...overrides,
  };
}

describe("T-34/T-35/T-36 导航命令", () => {
  test("绑定覆盖标签、序号与侧栏命令，且不重复默认 leader 绑定", () => {
    const feature = createNavigationFeature({ actions: actions(), flags: flags() });
    const combos = feature.bindings.map((binding) => binding.combo);
    expect(combos).toContain("ctrl+tab");
    expect(combos).toContain("meta+down");
    expect(combos).toContain("ctrl+shift+t");
    expect(combos).toContain("leader+w");
    expect(combos).toContain("leader+s");
    expect(combos).toContain("ctrl+1");
    expect(combos).toContain("ctrl+0");
    for (const reserved of ["leader+q", "leader+n", "leader+m", "leader+t", "leader+h", "ctrl+p"]) {
      expect(combos).not.toContain(reserved);
    }
    const seen = new Set<string>();
    for (const binding of feature.bindings) {
      const key = binding.layer + ":" + binding.combo;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  test("命令注册表条目与目录 id 同源", () => {
    const feature = createNavigationFeature({ actions: actions(), flags: flags() });
    const registryIds = feature.tuiCommands.map((command) => command.id);
    const catalogIds = feature.catalog.all().map((command) => command.id);
    expect(registryIds).toEqual(catalogIds);
    expect(feature.catalog.coverage().percent).toBe(100);
  });

  test("面板上下文优先于标签与会话", () => {
    const feature = createNavigationFeature({
      actions: actions(),
      flags: flags({ panelOpen: () => true }),
    });
    expect(feature.paletteContext().context).toBe("panel");
    const session = createNavigationFeature({
      actions: actions(),
      flags: flags({ tabsEnabled: () => false, sessionActive: () => true }),
    });
    expect(session.paletteContext().context).toBe("session");
    const home = createNavigationFeature({
      actions: actions(),
      flags: flags({ tabsEnabled: () => false, sessionActive: () => false }),
    });
    expect(home.paletteContext().context).toBe("global");
  });

  test("帮助分区包含标签与通用命令，footer 提示随上下文变化", () => {
    const feature = createNavigationFeature({ actions: actions(), flags: flags() });
    const helpIds = feature.helpSections().map((section) => section.id);
    expect(helpIds).toContain("tabs");
    expect(helpIds).toContain("global");
    const hints = feature.footerHints();
    expect(hints.map((hint) => hint.id)).toContain("tabs.next");
    const noTabs = createNavigationFeature({ actions: actions(), flags: flags({ tabsEnabled: () => false }) });
    expect(noTabs.footerHints().map((hint) => hint.id)).not.toContain("tabs.next");
  });

  test("序号与快速切换命令按槽位执行", () => {
    const selected: number[] = [];
    const quick: number[] = [];
    const base = actions();
    const feature = createNavigationFeature({
      actions: { ...base, selectTab: (index) => selected.push(index), quickSwitch: (slot) => quick.push(slot) },
      flags: flags(),
    });
    const byId = new Map(feature.tuiCommands.map((command) => [command.id, command]));
    byId.get("tabs.select-3")?.run();
    byId.get("tabs.select-10")?.run();
    byId.get("tabs.quick-2")?.run();
    expect(selected).toEqual([2, 9]);
    expect(quick).toEqual([2]);
  });

  test("快速切换只在标签禁用时可用，序号选择只在启用时可用", () => {
    const enabled = createNavigationFeature({ actions: actions(), flags: flags() });
    const disabled = createNavigationFeature({ actions: actions(), flags: flags({ tabsEnabled: () => false }) });
    const pick = (feature: typeof enabled, id: string) => feature.tuiCommands.find((command) => command.id === id);
    expect(pick(enabled, "tabs.select-1")?.enabled?.()).toBe(true);
    expect(pick(enabled, "tabs.quick-1")?.enabled?.()).toBe(false);
    expect(pick(disabled, "tabs.select-1")?.enabled?.()).toBe(false);
    expect(pick(disabled, "tabs.quick-1")?.enabled?.()).toBe(true);
  });
});
