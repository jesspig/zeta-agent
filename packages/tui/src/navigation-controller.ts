/**
 * 导航控制器：把标签、侧栏与右栏的状态、命令目录和视图 props 收拢在一个可测试对象里。
 *
 * runtime-app 只负责创建控制器并把返回的 props 交给对应视图，
 * 标签状态仍以会话路由为唯一事实源：路由进入会话时开标签，关闭最后一个标签回首页。
 */
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import type { Command } from "./command-palette";
import type { FooterHint, HelpSection } from "./command-catalog";
import type { SidebarContent, SidebarLayout } from "./sidebar";
import { resolveSidebar, sidebarContent } from "./sidebar";
import type { TabMenuState, TabState } from "./tabs";
import { createTabStore } from "./tabs";
import type { RightPanelState } from "./panel";
import { closePanel, closedPanel, focusForClick, openPanel, resizePanel, setPresentation, toggleFocus } from "./panel";
import { createNavigationFeature, type NavigationFeature } from "./navigation-commands";
import type { TabBarProps, TabContextMenuProps } from "./components/tab-bar";
import type { SidebarProps } from "./components/sidebar";
import type { WhichKeyProps } from "./components/hint-bar";
import type { RightPanelProps } from "./components/right-panel";

export interface NavigationControllerDeps {
  readonly width: Accessor<number>;
  readonly height?: Accessor<number>;
  readonly isHome: Accessor<boolean>;
  readonly sessionKey: Accessor<string>;
  readonly sessionTitle: Accessor<string>;
  readonly project?: Accessor<string | undefined>;
  readonly branch?: Accessor<string | undefined>;
  readonly cwd?: Accessor<string | undefined>;
  readonly providerCount?: Accessor<number>;
  readonly connectionOpen?: Accessor<boolean>;
  readonly exitEnabled?: Accessor<boolean>;
  readonly onExit: () => void;
  readonly onNewSession: () => void;
  readonly onOpenModel: () => void;
  readonly onOpenTheme: () => void;
  readonly onOpenHelp: () => void;
  readonly onOpenPalette: () => void;
  readonly onHome: () => void;
  readonly onSession: () => void;
  readonly copyText?: (text: string) => void;
}

export interface NavigationController {
  readonly feature: NavigationFeature;
  tabState: Accessor<TabState>;
  panelState: Accessor<RightPanelState>;
  sidebarLayout: Accessor<SidebarLayout>;
  sidebarContent: Accessor<SidebarContent>;
  tabMenu: Accessor<TabMenuState | undefined>;
  setTabMenu(menu: TabMenuState | undefined): void;
  tabBarProps(): TabBarProps;
  /** 重命名当前标签；无活动标签返回 false。 */
  renameTab(title: string): boolean;
  tabMenuProps(): TabContextMenuProps | undefined;
  whichKeyProps(): WhichKeyProps | undefined;
  noteKey(combo: string): void;
  sidebarProps(): SidebarProps;
  rightPanelProps(): Omit<RightPanelProps, "children" | "terminal">;
  footerHints(): readonly FooterHint[];
  helpSections(): readonly HelpSection[];
  paletteCommands(extra?: readonly Command[]): readonly Command[];
  runPaletteCommand(command: Command): boolean;
}

export function createNavigationController(deps: NavigationControllerDeps): NavigationController {
  const tabs = createTabStore();
  const [tabState, setTabState] = createSignal(tabs.state());
  tabs.subscribe(() => setTabState(tabs.state()));
  const [tabMenu, setTabMenu] = createSignal<TabMenuState | undefined>(undefined);
  const [panelState, setPanelState] = createSignal<RightPanelState>(closedPanel());
  const [sidebarOpen, setSidebarOpen] = createSignal(false);
  const [pendingPrefix, setPendingPrefix] = createSignal<string | undefined>(undefined);
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    if (pendingTimer !== undefined) clearTimeout(pendingTimer);
  });
  const [collapsedOverrides, setCollapsedOverrides] = createSignal<Readonly<Record<string, boolean>>>({});

  createEffect(() => {
    if (deps.isHome()) return;
    const id = deps.sessionKey();
    tabs.open({
      id,
      title: deps.sessionTitle(),
      project: deps.project?.(),
      branch: deps.branch?.(),
    });
  });

  const sidebarLayout = createMemo<SidebarLayout>(() =>
    resolveSidebar({
      mode: sidebarOpen() ? "on" : "auto",
      totalWidth: deps.width(),
      drawerOpen: sidebarOpen(),
      rightPanelOpen: panelState().kind !== "none",
    }),
  );

  const rawSidebarContent = createMemo<SidebarContent>(() =>
    sidebarContent({
      sessionTitle: deps.sessionTitle(),
      cwd: deps.cwd?.(),
      branch: deps.branch?.(),
      providers: Array.from({ length: deps.providerCount?.() ?? 0 }, (_, index) => String(index)),
      height: deps.height?.() ?? 24,
    }),
  );

  const visibleSidebarContent = createMemo<SidebarContent>(() => {
    const base = rawSidebarContent();
    const overrides = collapsedOverrides();
    return {
      ...base,
      sections: base.sections.map((section) => {
        const override = overrides[section.id];
        if (override === undefined) return section;
        return override
          ? { ...section, collapsed: true, items: [], summary: section.title + " (" + String(section.allItems.length) + ")" }
          : { ...section, collapsed: false, items: section.allItems, summary: section.title };
      }),
    };
  });

  const closeTab = (id?: string): void => {
    const result = tabs.close(id);
    if (result.wentHome) deps.onHome();
  };
  const reopenTab = (): void => {
    const tab = tabs.reopen();
    if (tab !== undefined) deps.onSession();
  };
  const selectTab = (index: number): void => {
    tabs.selectIndex(index);
    deps.onSession();
  };

  let feature: NavigationFeature;
  const featureRef = (): NavigationFeature => feature;

  const actions = {
    exit: () => deps.onExit(),
    newSession: () => deps.onNewSession(),
    openModel: () => deps.onOpenModel(),
    openTheme: () => deps.onOpenTheme(),
    openHelp: () => deps.onOpenHelp(),
    openPalette: () => deps.onOpenPalette(),
    nextTab: () => tabs.cycle(1),
    prevTab: () => tabs.cycle(-1),
    nextUnread: () => tabs.nextUnread(1),
    prevUnread: () => tabs.nextUnread(-1),
    closeTab: () => closeTab(),
    reopenTab,
    openTabMenu: () => setTabMenu({ source: "new" }),
    selectTab,
    quickSwitch: (slot: number) => tabs.quickSwitch(slot, tabs.tabs().map((tab) => tab.id)),
    historyNext: () => tabs.cycle(1),
    toggleSidebar: () => setSidebarOpen((value) => !value),
    closeSidebar: () => setSidebarOpen(false),
    togglePanelFocus: () => setPanelState((state) => toggleFocus(state)),
    closePanel: () => setPanelState(closePanel()),
    toggleFullscreen: () =>
      setPanelState((state) =>
        setPresentation(state, state.presentation === "fullscreen" ? "parallel" : "fullscreen", deps.width()),
      ),
    openTerminal: () => setPanelState((state) => openPanel(state, "terminal", deps.width())),
  };

  feature = createNavigationFeature({
    actions,
    flags: {
      exitEnabled: () => deps.exitEnabled?.() ?? true,
      tabsEnabled: () => tabState().tabs.length > 0,
      panelOpen: () => panelState().kind !== "none",
      sidebarVisible: () => sidebarLayout().presentation !== "hidden",
      sessionActive: () => !deps.isHome(),
      connected: () => deps.connectionOpen?.() ?? true,
    },
  });

  const tabBarProps = (): TabBarProps => ({
    state: tabState(),
    orientation: "horizontal",
    width: deps.width(),
    menu: tabMenu(),
    onActivate: (id) => {
      tabs.activate(id);
      deps.onSession();
    },
    onClose: closeTab,
    onNew: () => {
      setTabMenu(undefined);
      deps.onNewSession();
    },
    onSearch: () => deps.onOpenPalette(),
    onReorder: (id, index) => tabs.move(id, index),
    onContextMenu: (menu) => setTabMenu(menu),
    onRename: (id) => {
      tabs.update(id, { renaming: true });
      setTabMenu(undefined);
    },
    onRenameCommit: (id, title) => tabs.rename(id, title),
    onRenameCancel: (id) => tabs.update(id, { renaming: false }),
    onCopyId: (id) => deps.copyText?.(id),
    onReopen: (id) => {
      const tab = tabs.reopen(id);
      if (tab !== undefined) deps.onSession();
      setTabMenu(undefined);
    },
    onScroll: (delta) => tabs.cycle(delta),
  });

  const tabMenuProps = (): TabContextMenuProps | undefined => {
    const menu = tabMenu();
    if (menu === undefined) return undefined;
    const bar = tabBarProps();
    return {
      menu,
      target: tabState().tabs.find((tab) => tab.id === menu.targetId),
      recent: tabState().recentClosed,
      onNew: bar.onNew,
      onRename: bar.onRename,
      onCopyId: bar.onCopyId,
      onClose: (id) => {
        bar.onClose?.(id);
        setTabMenu(undefined);
      },
      onReopen: bar.onReopen,
      onDismiss: () => setTabMenu(undefined),
    };
  };

  return {
    feature,
    tabState,
    panelState,
    sidebarLayout,
    sidebarContent: visibleSidebarContent,
    tabMenu,
    setTabMenu,
    tabBarProps,
    renameTab: (title) => {
      const id = tabs.activeId();
      return id === undefined ? false : tabs.rename(id, title);
    },
    tabMenuProps,
    noteKey: (combo) => {
      if (pendingTimer !== undefined) clearTimeout(pendingTimer);
      if (combo === "ctrl+x") {
        setPendingPrefix("ctrl+x");
        pendingTimer = setTimeout(() => setPendingPrefix(undefined), 2000);
      } else {
        setPendingPrefix(undefined);
      }
    },
    whichKeyProps: () => {
      const prefix = pendingPrefix();
      if (prefix === undefined) return undefined;
      return { prefix, entries: featureRef().catalog.whichKey("leader+", featureRef().paletteContext()) };
    },
    sidebarProps: () => ({
      layout: sidebarLayout(),
      content: visibleSidebarContent(),
      onClose: () => setSidebarOpen(false),
      onToggleSection: (id) => {
        const section = visibleSidebarContent().sections.find((entry) => entry.id === id);
        if (section === undefined) return;
        setCollapsedOverrides((current) => ({ ...current, [id]: !section.collapsed }));
      },
      onConnect: () => deps.onOpenModel(),
      onOpenDirectory: () => deps.onOpenPalette(),
    }),
    rightPanelProps: () => ({
      state: panelState(),
      availableWidth: deps.width(),
      onFocus: (region) => setPanelState((state) => focusForClick(state, region)),
      onClose: () => setPanelState(closePanel()),
      onResize: (width) => setPanelState((state) => resizePanel(state, width, deps.width())),
      onPresentation: (presentation) => setPanelState((state) => setPresentation(state, presentation, deps.width())),
    }),
    footerHints: () => featureRef().footerHints(),
    helpSections: () => featureRef().helpSections(),
    paletteCommands: (extra = []) => {
      const current = featureRef();
      const entries = current.catalog.paletteFlat(current.paletteContext()).map((entry) => ({
        id: entry.command.id,
        title: entry.command.title,
        group: entry.group,
        shortcuts: entry.shortcuts,
        suggested: entry.suggested,
        disabled: entry.disabled,
      }));
      return [...entries, ...extra.filter((command) => current.catalog.resolve(command.id) === undefined)];
    },
    runPaletteCommand: (command) => {
      const entry = featureRef().catalog.resolve(command.id);
      if (entry?.run === undefined) return false;
      void entry.run();
      return true;
    },
  };
}

