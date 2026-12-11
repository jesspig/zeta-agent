/**
 * 侧栏与抽屉模型。
 *
 * 侧栏固定 42 列；自动模式仅在可用宽度大于 120 列时内联显示，
 * 窄屏或手动打开但空间不足时改为覆盖在会话上的抽屉。
 */

export type SidebarMode = "auto" | "on" | "off";
export type SidebarPresentation = "hidden" | "inline" | "drawer";

export const SIDEBAR_WIDTH = 42;
export const SIDEBAR_AUTO_MIN_WIDTH = 120;
export const SIDEBAR_INTRO_MIN_HEIGHT = 22;

export interface SidebarContext {
  readonly mode: SidebarMode;
  readonly totalWidth: number;
  readonly isSubSession?: boolean;
  readonly drawerOpen?: boolean;
  readonly rightPanelOpen?: boolean;
}

export interface SidebarLayout {
  readonly presentation: SidebarPresentation;
  readonly width: number;
  readonly overlay: boolean;
  readonly dimmed: boolean;
}

export function resolveSidebar(context: SidebarContext): SidebarLayout {
  const hidden: SidebarLayout = { presentation: "hidden", width: 0, overlay: false, dimmed: false };
  if (context.isSubSession === true) return hidden;
  if (context.rightPanelOpen === true) return hidden;
  if (context.mode === "off") return hidden;
  const wide = context.totalWidth > SIDEBAR_AUTO_MIN_WIDTH;
  if (wide) return { presentation: "inline", width: SIDEBAR_WIDTH, overlay: false, dimmed: false };
  if (context.mode === "on" || context.drawerOpen === true) {
    return {
      presentation: "drawer",
      width: Math.min(SIDEBAR_WIDTH, Math.max(1, context.totalWidth)),
      overlay: true,
      dimmed: true,
    };
  }
  return hidden;
}

/** 转义在侧栏可见且宽度不超过 120 列时关闭侧栏。 */
export function escapeClosesSidebar(layout: SidebarLayout, totalWidth: number): boolean {
  return layout.presentation !== "hidden" && totalWidth <= SIDEBAR_AUTO_MIN_WIDTH;
}

export interface SidebarItem {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly kind: "title" | "section" | "entry" | "footer";
}

export interface SidebarSectionInput {
  readonly title: string;
  readonly entries: readonly string[];
  readonly collapsed?: boolean;
}

export interface SidebarInput {
  readonly sessionTitle: string;
  readonly externalTools?: SidebarSectionInput;
  readonly todos?: SidebarSectionInput;
  readonly usage?: readonly string[];
  readonly cwd?: string;
  readonly branch?: string;
  readonly providers?: readonly string[];
  readonly introDismissed?: boolean;
  readonly height: number;
}

export interface SidebarSection {
  readonly id: string;
  readonly title: string;
  readonly items: readonly string[];
  readonly allItems: readonly string[];
  readonly collapsed: boolean;
  readonly summary: string;
}

export interface SidebarContent {
  readonly title: SidebarItem;
  readonly sections: readonly SidebarSection[];
  readonly intro: string | undefined;
  readonly footer: readonly SidebarItem[];
}

const COLLAPSE_AT = 2;

function foldSection(id: string, input: SidebarSectionInput | undefined): SidebarSection | undefined {
  if (input === undefined || input.entries.length === 0) return undefined;
  const collapsed = input.collapsed ?? input.entries.length > COLLAPSE_AT;
  return {
    id,
    title: input.title,
    items: collapsed ? [] : input.entries,
    allItems: input.entries,
    collapsed,
    summary: collapsed ? input.title + " (" + String(input.entries.length) + ")" : input.title,
  };
}

export function sidebarContent(input: SidebarInput): SidebarContent {
  const sections: SidebarSection[] = [];
  for (const section of [foldSection("tools", input.externalTools), foldSection("todos", input.todos)]) {
    if (section !== undefined) sections.push(section);
  }
  if (input.usage !== undefined && input.usage.length > 0) {
    sections.push({ id: "usage", title: "用量", items: input.usage, allItems: input.usage, collapsed: false, summary: "用量" });
  }
  const connected = (input.providers?.length ?? 0) > 0;
  const intro =
    input.height >= SIDEBAR_INTRO_MIN_HEIGHT && !connected && input.introDismissed !== true
      ? "连接模型提供者以开始"
      : undefined;
  const footer: SidebarItem[] = [];
  if (input.cwd !== undefined) footer.push({ id: "cwd", label: input.cwd, kind: "footer" });
  if (input.branch !== undefined) footer.push({ id: "branch", label: input.branch, kind: "footer" });
  return {
    title: { id: "title", label: input.sessionTitle, kind: "title" },
    sections,
    intro,
    footer,
  };
}

export function toggleSectionCollapsed(content: SidebarContent, id: string): SidebarContent {
  return {
    ...content,
    sections: content.sections.map((section) => {
      if (section.id !== id) return section;
      const collapsed = !section.collapsed;
      return {
        ...section,
        collapsed,
        items: collapsed ? [] : section.allItems,
        summary: collapsed ? section.title + " (" + String(section.allItems.length) + ")" : section.title,
      };
    }),
  };
}
