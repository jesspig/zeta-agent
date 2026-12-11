/**
 * 导航命令：标签、侧栏、右栏与帮助/面板的可执行命令、默认绑定与可发现性元数据。
 *
 * 同一份条目同时生成命令目录（面板/帮助/footer 提示）、键位绑定与旧式命令注册表条目，
 * 避免提示与实际绑定分叉。
 */
import type { CommandCatalog, CatalogCommand, CatalogQueryContext, FooterHint, HelpSection } from "./command-catalog";
import { createCommandCatalog } from "./command-catalog";
import { normalizeKeyCombo } from "./keymap";
import type { KeyBinding, TuiCommand } from "./keymap";

export interface NavigationActions {
  readonly exit: () => void;
  readonly newSession: () => void;
  readonly openModel: () => void;
  readonly openTheme: () => void;
  readonly openHelp: () => void;
  readonly openPalette: () => void;
  readonly nextTab: () => void;
  readonly prevTab: () => void;
  readonly nextUnread: () => void;
  readonly prevUnread: () => void;
  readonly closeTab: () => void;
  readonly reopenTab: () => void;
  readonly openTabMenu: () => void;
  readonly selectTab: (index: number) => void;
  readonly quickSwitch: (slot: number) => void;
  readonly historyNext: () => void;
  readonly toggleSidebar: () => void;
  readonly closeSidebar: () => void;
  readonly togglePanelFocus: () => void;
  readonly closePanel: () => void;
  readonly toggleFullscreen: () => void;
  readonly openTerminal: () => void;
}

export interface NavigationFlags {
  readonly exitEnabled?: () => boolean;
  readonly tabsEnabled: () => boolean;
  readonly panelOpen: () => boolean;
  readonly sidebarVisible: () => boolean;
  readonly sessionActive: () => boolean;
  readonly connected?: () => boolean;
}

interface NavEntry {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly contexts?: readonly CatalogQueryContext["context"][];
  readonly keys?: readonly string[];
  readonly display?: readonly string[];
  readonly run: () => void;
  readonly enabled?: () => boolean;
  readonly panel?: boolean;
  readonly help?: boolean;
  readonly footer?: boolean;
  readonly suggest?: boolean | ((ctx: CatalogQueryContext) => boolean);
  readonly keywords?: readonly string[];
}

export interface NavigationFeature {
  readonly catalog: CommandCatalog;
  readonly bindings: readonly KeyBinding[];
  readonly tuiCommands: readonly TuiCommand[];
  paletteContext(): CatalogQueryContext;
  footerHints(limit?: number): readonly FooterHint[];
  helpSections(): readonly HelpSection[];
}

export function createNavigationFeature(options: {
  readonly actions: NavigationActions;
  readonly flags: NavigationFlags;
}): NavigationFeature {
  const { actions, flags } = options;
  const entries: NavEntry[] = [
    {
      id: "app.exit",
      title: "退出",
      group: "应用",
      keys: ["leader+q"],
      display: ["leader+q"],
      run: actions.exit,
      enabled: flags.exitEnabled,
    },
    {
      id: "session.new",
      title: "新建会话",
      group: "会话",
      keys: ["leader+n"],
      display: ["leader+n"],
      run: actions.newSession,
      suggest: (ctx) => ctx.onSessionPage === true,
    },
    {
      id: "model.list",
      title: "选择模型",
      group: "模型",
      keys: ["leader+m"],
      display: ["leader+m"],
      run: actions.openModel,
      suggest: true,
    },
    { id: "theme.switch", title: "切换主题", group: "外观", keys: ["leader+t"], display: ["leader+t"], run: actions.openTheme },
    { id: "help.show", title: "显示帮助", group: "应用", keys: ["leader+h", "?"], display: ["leader+h", "?"], run: actions.openHelp },
    { id: "palette.show", title: "命令面板", group: "应用", keys: ["ctrl+p"], display: ["ctrl+p"], run: actions.openPalette },
    {
      id: "tabs.next",
      title: "下一个标签",
      group: "标签",
      contexts: ["tabs"],
      keys: ["ctrl+tab", "alt+down"],
      display: ["ctrl+tab", "alt+↓"],
      run: actions.nextTab,
      enabled: flags.tabsEnabled,
      footer: true,
    },
    {
      id: "tabs.prev",
      title: "上一个标签",
      group: "标签",
      contexts: ["tabs"],
      keys: ["ctrl+shift+tab", "alt+up"],
      display: ["ctrl+shift+tab", "alt+↑"],
      run: actions.prevTab,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.next-unread",
      title: "下一个未读标签",
      group: "标签",
      contexts: ["tabs"],
      keys: ["alt+shift+down"],
      display: ["alt+shift+↓"],
      run: actions.nextUnread,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.prev-unread",
      title: "上一个未读标签",
      group: "标签",
      contexts: ["tabs"],
      keys: ["alt+shift+up"],
      display: ["alt+shift+↑"],
      run: actions.prevUnread,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.close",
      title: "关闭标签",
      group: "标签",
      contexts: ["tabs"],
      keys: ["leader+w"],
      display: ["leader+w"],
      run: actions.closeTab,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.reopen",
      title: "重开标签",
      group: "标签",
      contexts: ["tabs"],
      keys: ["ctrl+shift+t"],
      display: ["ctrl+shift+t"],
      run: actions.reopenTab,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.menu",
      title: "打开标签菜单",
      group: "标签",
      contexts: ["tabs"],
      keys: ["ctrl+o"],
      display: ["ctrl+o"],
      run: actions.openTabMenu,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.history-next",
      title: "历史前进",
      group: "标签",
      contexts: ["tabs"],
      keys: ["ctrl+i"],
      display: ["ctrl+i"],
      run: actions.historyNext,
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.select",
      title: "按序号选择标签",
      group: "标签",
      contexts: ["tabs"],
      display: ["ctrl+1…9", "ctrl+0"],
      run: () => actions.selectTab(0),
      enabled: flags.tabsEnabled,
    },
    {
      id: "tabs.quick-switch",
      title: "快速切换会话",
      group: "标签",
      contexts: ["tabs"],
      display: ["leader+1…9"],
      run: () => actions.quickSwitch(1),
      enabled: () => !flags.tabsEnabled(),
    },
    {
      id: "sidebar.toggle",
      title: "切换侧栏",
      group: "导航",
      keys: ["leader+s"],
      display: ["leader+s"],
      run: actions.toggleSidebar,
    },
    { id: "sidebar.close", title: "关闭侧栏", group: "导航", run: actions.closeSidebar, enabled: flags.sidebarVisible },
    {
      id: "panel.focus",
      title: "切换会话/右栏焦点",
      group: "导航",
      contexts: ["panel"],
      keys: ["leader+e"],
      display: ["leader+e"],
      run: actions.togglePanelFocus,
      enabled: flags.panelOpen,
    },
    { id: "panel.close", title: "关闭面板", group: "导航", contexts: ["panel"], run: actions.closePanel, enabled: flags.panelOpen },
    {
      id: "panel.fullscreen",
      title: "切换全屏",
      group: "导航",
      contexts: ["panel"],
      run: actions.toggleFullscreen,
      enabled: flags.panelOpen,
    },
    { id: "panel.terminal", title: "打开终端", group: "导航", run: actions.openTerminal },
  ];

  for (let slot = 1; slot <= 10; slot += 1) {
    const key = slot === 10 ? "ctrl+0" : "ctrl+" + String(slot);
    entries.push({
      id: "tabs.select-" + String(slot),
      title: "选择标签 " + String(slot),
      group: "标签",
      contexts: ["tabs"],
      keys: [key],
      run: () => actions.selectTab(slot - 1),
      enabled: flags.tabsEnabled,
      panel: false,
      help: false,
      footer: false,
    });
  }
  for (let slot = 1; slot <= 9; slot += 1) {
    entries.push({
      id: "tabs.quick-" + String(slot),
      title: "快速切换 " + String(slot),
      group: "标签",
      contexts: ["tabs"],
      keys: ["leader+" + String(slot)],
      run: () => actions.quickSwitch(slot),
      enabled: () => !flags.tabsEnabled(),
      panel: false,
      help: false,
      footer: false,
    });
  }

  const catalogCommands: CatalogCommand[] = entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    group: entry.group,
    contexts: entry.contexts,
    shortcuts: entry.display ?? entry.keys,
    keywords: entry.keywords,
    panel: entry.panel,
    help: entry.help,
    footer: entry.footer,
    suggest: entry.suggest,
    enabled: entry.enabled === undefined ? undefined : () => entry.enabled?.() ?? true,
    run: entry.run,
  }));
  const catalog = createCommandCatalog(catalogCommands);
  const reserved = new Set(
    ["leader+q", "leader+n", "leader+m", "leader+t", "leader+h", "ctrl+p"].map((combo) => normalizeKeyCombo(combo)),
  );
  const bindings: KeyBinding[] = [];
  for (const entry of entries) {
    for (const combo of entry.keys ?? []) {
      if (reserved.has(normalizeKeyCombo(combo))) continue;
      bindings.push({ combo: normalizeKeyCombo(combo), action: entry.id, layer: "app" });
    }
  }
  const tuiCommands: TuiCommand[] = entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    group: entry.group,
    enabled: entry.enabled,
    run: entry.run,
  }));

  const paletteContext = (): CatalogQueryContext => ({
    context: flags.panelOpen() ? "panel" : flags.tabsEnabled() ? "tabs" : flags.sessionActive() ? "session" : "global",
    hasSessions: flags.tabsEnabled(),
    onSessionPage: flags.sessionActive(),
    connected: flags.connected?.() ?? true,
    tabsEnabled: flags.tabsEnabled(),
  });

  return {
    catalog,
    bindings,
    tuiCommands,
    paletteContext,
    footerHints: (limit) => catalog.footerHints(paletteContext(), limit),
    helpSections: () => catalog.help(paletteContext()),
  };
}
