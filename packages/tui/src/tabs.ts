/**
 * 会话标签模型。
 *
 * 标签只是路由的投影：打开、激活、关闭、重开、重命名与未读/忙碌状态都在这里维护，
 * 视图层只读取快照并回调。最近关闭栈上限 25，重开按原序号恢复。
 */

export type TabIndicatorStyle = "status" | "index";
export type TabOrientation = "horizontal" | "vertical";

export interface TabInfo {
  readonly id: string;
  readonly title: string;
  readonly project?: string;
  readonly branch?: string;
  readonly directory?: string;
  readonly busy?: boolean;
  readonly attention?: boolean;
  readonly unread?: boolean;
  readonly pulse?: boolean;
  readonly renaming?: boolean;
}

export interface ClosedTab {
  readonly tab: TabInfo;
  readonly index: number;
}

export interface TabMenuState {
  readonly targetId?: string;
  readonly source: "tab" | "new";
}

export interface TabState {
  readonly tabs: readonly TabInfo[];
  readonly activeId: string | undefined;
  readonly recentClosed: readonly ClosedTab[];
}

export interface CloseResult {
  readonly closed: TabInfo | undefined;
  readonly activeId: string | undefined;
  readonly wentHome: boolean;
}

export interface TabStoreOptions {
  readonly maxRecentClosed?: number;
  /** 空标题时自动生成；默认使用会话标识。 */
  readonly autoTitle?: (id: string) => string;
}

export interface TabStore {
  state(): TabState;
  tabs(): readonly TabInfo[];
  active(): TabInfo | undefined;
  activeId(): string | undefined;
  open(tab: TabInfo): TabInfo;
  activate(id: string): boolean;
  close(id?: string): CloseResult;
  reopen(id?: string): TabInfo | undefined;
  rename(id: string, title: string): boolean;
  update(id: string, patch: Partial<TabInfo>): boolean;
  cycle(delta: 1 | -1): TabInfo | undefined;
  nextUnread(delta: 1 | -1): TabInfo | undefined;
  selectIndex(index: number): TabInfo | undefined;
  quickSwitch(slot: number, recentSessionIds: readonly string[]): TabInfo | undefined;
  move(id: string, toIndex: number): boolean;
  markUnread(id: string): boolean;
  markRead(id: string): boolean;
  unreadCount(): number;
  subscribe(listener: () => void): () => void;
}

const DEFAULT_MAX_RECENT = 25;

export function createTabStore(options: TabStoreOptions = {}): TabStore {
  const maxRecent = options.maxRecentClosed ?? DEFAULT_MAX_RECENT;
  const autoTitle = options.autoTitle ?? ((id: string) => id);
  let tabs: TabInfo[] = [];
  let activeId: string | undefined;
  let recentClosed: ClosedTab[] = [];
  const listeners = new Set<() => void>();

  const snapshot = (): TabState => ({
    tabs: [...tabs],
    activeId,
    recentClosed: recentClosed.map((entry) => ({ tab: entry.tab, index: entry.index })),
  });
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const indexOf = (id: string): number => tabs.findIndex((tab) => tab.id === id);
  const requireTab = (id: string): TabInfo | undefined => tabs.find((tab) => tab.id === id);
  const activateAt = (index: number): TabInfo | undefined => {
    const tab = tabs[index];
    if (tab === undefined) return undefined;
    activeId = tab.id;
    emit();
    return tab;
  };

  return {
    state: snapshot,
    tabs: () => [...tabs],
    active: () => (activeId === undefined ? undefined : requireTab(activeId)),
    activeId: () => activeId,
    open(tab) {
      const existing = requireTab(tab.id);
      if (existing !== undefined) {
        activeId = existing.id;
        emit();
        return existing;
      }
      tabs = [...tabs, tab];
      activeId = tab.id;
      emit();
      return tab;
    },
    activate(id) {
      const index = indexOf(id);
      if (index < 0) return false;
      activateAt(index);
      return true;
    },
    close(id) {
      const targetId = id ?? activeId;
      if (targetId === undefined) return { closed: undefined, activeId, wentHome: false };
      const index = indexOf(targetId);
      if (index < 0) return { closed: undefined, activeId, wentHome: false };
      const closed = tabs[index] as TabInfo;
      const wasActive = activeId === targetId;
      tabs = tabs.filter((tab) => tab.id !== targetId);
      recentClosed = [{ tab: closed, index }, ...recentClosed.filter((entry) => entry.tab.id !== targetId)].slice(0, maxRecent);
      if (wasActive) {
        const neighbor = tabs[Math.min(index, tabs.length - 1)];
        activeId = neighbor?.id;
      }
      emit();
      return { closed, activeId, wentHome: wasActive && activeId === undefined };
    },
    reopen(id) {
      while (recentClosed.length > 0) {
        const index = id === undefined ? 0 : recentClosed.findIndex((entry) => entry.tab.id === id);
        if (index < 0) return undefined;
        const entry = recentClosed[index] as ClosedTab;
        recentClosed = [...recentClosed.slice(0, index), ...recentClosed.slice(index + 1)];
        if (requireTab(entry.tab.id) !== undefined) continue;
        const restored = { ...entry.tab, renaming: false };
        const at = Math.min(Math.max(0, entry.index), tabs.length);
        tabs = [...tabs.slice(0, at), restored, ...tabs.slice(at)];
        activeId = restored.id;
        emit();
        return restored;
      }
      return undefined;
    },
    rename(id, title) {
      const index = indexOf(id);
      if (index < 0) return false;
      const trimmed = title.trim();
      const nextTitle = trimmed.length > 0 ? trimmed : autoTitle(id);
      tabs = tabs.map((tab) => (tab.id === id ? { ...tab, title: nextTitle, renaming: false } : tab));
      emit();
      return true;
    },
    update(id, patch) {
      const index = indexOf(id);
      if (index < 0) return false;
      tabs = tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab));
      emit();
      return true;
    },
    cycle(delta) {
      if (tabs.length === 0) return undefined;
      const current = activeId === undefined ? -1 : indexOf(activeId);
      const next = ((current < 0 ? 0 : current) + delta + tabs.length) % tabs.length;
      return activateAt(next);
    },
    nextUnread(delta) {
      if (tabs.length === 0) return undefined;
      const current = activeId === undefined ? -1 : indexOf(activeId);
      for (let step = 1; step <= tabs.length; step += 1) {
        const index = ((current + delta * step) % tabs.length + tabs.length) % tabs.length;
        const tab = tabs[index] as TabInfo;
        if (tab.unread === true || tab.attention === true) {
          activeId = tab.id;
          emit();
          return tab;
        }
      }
      return undefined;
    },
    selectIndex(index) {
      if (index < 0 || index >= tabs.length) return undefined;
      return activateAt(index);
    },
    quickSwitch(slot, recentSessionIds) {
      if (slot < 1 || slot > 9) return undefined;
      const id = recentSessionIds[slot - 1];
      if (id === undefined) return undefined;
      return this.activate(id) ? requireTab(id) : undefined;
    },
    move(id, toIndex) {
      const from = indexOf(id);
      if (from < 0) return false;
      const target = Math.min(Math.max(0, toIndex), tabs.length - 1);
      if (target === from) {
        activeId = id;
        emit();
        return true;
      }
      const next = [...tabs];
      const [moved] = next.splice(from, 1);
      if (moved === undefined) return false;
      next.splice(target, 0, moved);
      tabs = next;
      activeId = id;
      emit();
      return true;
    },
    markUnread(id) {
      const index = indexOf(id);
      if (index < 0) return false;
      if (activeId === id) return false;
      tabs = tabs.map((tab) => (tab.id === id ? { ...tab, unread: true } : tab));
      emit();
      return true;
    },
    markRead(id) {
      const index = indexOf(id);
      if (index < 0) return false;
      if (tabs[index]?.unread !== true) return false;
      tabs = tabs.map((tab) => (tab.id === id ? { ...tab, unread: false } : tab));
      emit();
      return true;
    },
    unreadCount: () => tabs.filter((tab) => tab.unread === true).length,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const HORIZONTAL_TAB_MIN_WIDTH = 8;
export const HORIZONTAL_TAB_IDEAL_WIDTH = 22;
export const HORIZONTAL_TAB_MAX_WIDTH = 32;
export const VERTICAL_TAB_DEFAULT_WIDTH = 42;
export const VERTICAL_TAB_MIN_WIDTH = 5;
export const VERTICAL_TAB_MAX_WIDTH = 72;
export const VERTICAL_TAB_SESSION_MIN_WIDTH = 44;

export function tabOrientation(totalWidth: number, tabWidth = VERTICAL_TAB_DEFAULT_WIDTH): TabOrientation {
  return totalWidth >= tabWidth + VERTICAL_TAB_SESSION_MIN_WIDTH ? "vertical" : "horizontal";
}

export function clampVerticalTabWidth(desired: number, totalWidth: number): number {
  const room = totalWidth - VERTICAL_TAB_SESSION_MIN_WIDTH;
  const upper = Math.min(VERTICAL_TAB_MAX_WIDTH, Math.max(VERTICAL_TAB_MIN_WIDTH, room));
  return Math.max(VERTICAL_TAB_MIN_WIDTH, Math.min(Math.round(desired), upper));
}

export function horizontalTabWidth(available: number, count: number): number {
  if (count <= 0) return HORIZONTAL_TAB_IDEAL_WIDTH;
  const per = Math.floor(available / count);
  if (per >= HORIZONTAL_TAB_MAX_WIDTH) return HORIZONTAL_TAB_MAX_WIDTH;
  if (per >= HORIZONTAL_TAB_IDEAL_WIDTH) return HORIZONTAL_TAB_IDEAL_WIDTH;
  return Math.max(HORIZONTAL_TAB_MIN_WIDTH, per);
}

export interface TabOverflow {
  readonly capacity: number;
  readonly hidden: number;
  readonly visible: number;
}

export function tabOverflow(available: number, tabWidth: number, count: number): TabOverflow {
  const width = Math.max(1, tabWidth);
  const capacity = Math.max(0, Math.floor(available / width));
  const visible = Math.min(count, capacity);
  return { capacity, hidden: Math.max(0, count - visible), visible };
}

export function indicatorFor(tab: TabInfo, index: number, style: TabIndicatorStyle = "status"): string {
  if (style === "index") return String(index + 1);
  if (tab.attention === true) return "!";
  if (tab.busy === true) return "*";
  if (tab.unread === true) return "●";
  return " ";
}

const SPINNER_FRAMES: readonly string[] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const SPINNER_FRAME_MS = 80;

export function spinnerFrame(elapsedMs: number): string {
  const index = Math.floor(Math.max(0, elapsedMs) / SPINNER_FRAME_MS) % SPINNER_FRAMES.length;
  return SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0] as string;
}

/** 未读水位回写失败后的指数退避：250ms 起，封顶 5s。 */
export function unreadRetryDelay(attempt: number): number {
  const safe = Math.max(0, Math.floor(attempt));
  return Math.min(250 * 2 ** safe, 5000);
}

export type TabDisplayMode = "auto" | "on" | "off";
export type TabScope = "global" | "directory";

export interface TabVisibilityInput {
  readonly mode: TabDisplayMode;
  readonly tabCount: number;
  readonly fullscreen?: boolean;
  readonly pluginPage?: boolean;
}

export function tabBarVisible(input: TabVisibilityInput): boolean {
  if (input.tabCount <= 0) return false;
  if (input.fullscreen === true) return false;
  if (input.pluginPage === true) return false;
  return input.mode !== "off";
}

export function scopeTabs(
  tabs: readonly TabInfo[],
  scope: TabScope,
  directory: string,
): readonly TabInfo[] {
  if (scope === "global") return [...tabs];
  return tabs.filter((tab) => tab.directory === undefined || tab.directory === directory);
}

export function truncateTabTitle(title: string, width: number): string {
  if (width <= 0) return "";
  if (title.length <= width) return title;
  if (width === 1) return "…";
  return title.slice(0, width - 1) + "…";
}
