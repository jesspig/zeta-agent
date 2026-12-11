import type { KeyEvent } from "@opentui/core";
import {
  createCommandRegistry,
  isImeCompositionKey,
  resolveKittyCombo,
  type CommandRegistry,
  type ReactiveKeymap,
} from "./keymap";
import type { SlashCommand } from "./slash";

/** 内置斜杠命令目录：根装配与命令面板共用（宿主目录在其后追加去重）。 */
export const BUILTIN_SLASH_COMMANDS: readonly SlashCommand[] = Object.freeze([
  { name: "help", description: "显示帮助与快捷键" },
  { name: "clear", description: "清空当前会话视图" },
  { name: "new", description: "新建会话" },
  { name: "model", description: "选择模型", argumentHint: "[model]" },
  { name: "theme", description: "切换主题", argumentHint: "[system|dark|light]" },
  { name: "settings", description: "打开设置" },
  { name: "connect", description: "设置 API 并拉取模型列表" },
  { name: "sidebar", description: "切换侧边栏" },
  { name: "stash", description: "暂存当前草稿" },
  { name: "stash-pop", description: "取回最近暂存" },
  { name: "stash-list", description: "列出暂存草稿" },
  { name: "queue", description: "查看排队提示词" },
  { name: "queue-drop", description: "撤销最早排队项" },
  { name: "compact", description: "压缩会话上下文" },
  { name: "export", description: "导出会话" },
  { name: "quit", description: "退出" },
]);

interface RootKeyHandlerDeps {
  readonly keymap: ReactiveKeymap;
  readonly commands: CommandRegistry;
  readonly editorText: () => string;
  readonly onExit: () => void;
  readonly toggleOverlay: () => void;
  readonly togglePalette: () => void;
  readonly toggleModelSelector: () => void;
  readonly closeHelp: () => void;
  readonly closeOverlay: () => void;
  readonly isHelpOpen: () => boolean;
  readonly isOverlayOpen: () => boolean;
}

/**
 * 根级键盘处理：Ctrl+C 双击退出、领导键序列分发、注册表动作与既有应用动作的兼容层。
 * 选择器与命令面板自行处理 Esc，编辑器负责候选关闭与中止运行。
 */
export function createRootKeyHandler(deps: RootKeyHandlerDeps) {
  let lastCtrlC = 0;
  return (key: KeyEvent): void => {
    if (key.eventType === "release" || isImeCompositionKey(key)) return;
    if (key.ctrl && key.name === "c") {
      if (deps.editorText().trim().length === 0) {
        const now = Date.now();
        if (now - lastCtrlC < 500) {
          key.preventDefault();
          key.stopPropagation();
          deps.onExit();
          return;
        }
        lastCtrlC = now;
      } else {
        lastCtrlC = 0;
      }
    }
    const combo = resolveKittyCombo(key);
    const fed = deps.keymap.feed(combo);
    if (fed.consumed) {
      key.preventDefault();
      key.stopPropagation();
      if (fed.action !== undefined) deps.commands.dispatch(fed.action);
      return;
    }
    const action = deps.keymap.resolve(combo)?.action;
    if (action !== undefined && deps.commands.dispatch(action)) {
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    if (action === "exit") {
      if (deps.editorText().trim().length === 0) {
        key.preventDefault();
        key.stopPropagation();
        deps.onExit();
      }
      return;
    }
    if (action === "confirm") {
      key.preventDefault();
      key.stopPropagation();
      deps.toggleOverlay();
      return;
    }
    if (action === "palette") {
      key.preventDefault();
      key.stopPropagation();
      deps.togglePalette();
      return;
    }
    if (action === "abort") {
      if (deps.isHelpOpen()) {
        key.preventDefault();
        key.stopPropagation();
        deps.closeHelp();
        return;
      }
      if (deps.isOverlayOpen()) {
        key.preventDefault();
        key.stopPropagation();
        deps.closeOverlay();
        return;
      }
      return;
    }
    if (deps.isOverlayOpen() && (key.name === "return" || key.name === "enter")) {
      key.preventDefault();
      key.stopPropagation();
      deps.closeOverlay();
      deps.onExit();
      return;
    }
    if (action === "model-selector") {
      key.preventDefault();
      key.stopPropagation();
      deps.toggleModelSelector();
    }
  };
}

export interface ZetaCommandDeps {
  readonly onExit: () => void;
  readonly exitEnabled: () => boolean;
  readonly toggleSidebar: () => void;
  readonly submitNewSession: () => void;
  readonly openModelSelector: () => void;
  readonly openThemeSelector: () => void;
  readonly openHelp: () => void;
}

/** 本仓界面命令注册表（IF-04）：退出、侧边栏、新建会话、模型、主题与帮助，前五项均有默认领导键序列。 */
export function createZetaCommands(deps: ZetaCommandDeps): CommandRegistry {
  return createCommandRegistry([
    {
      id: "app.exit",
      title: "退出",
      group: "应用",
      enabled: deps.exitEnabled,
      run: deps.onExit,
    },
    {
      id: "sidebar.toggle",
      title: "切换侧边栏",
      group: "界面",
      run: deps.toggleSidebar,
    },
    {
      id: "session.new",
      title: "新建会话",
      group: "会话",
      run: deps.submitNewSession,
    },
    {
      id: "model.list",
      title: "选择模型",
      group: "模型",
      run: deps.openModelSelector,
    },
    {
      id: "theme.switch",
      title: "切换主题",
      group: "外观",
      run: deps.openThemeSelector,
    },
    {
      id: "help.show",
      title: "显示帮助",
      group: "应用",
      run: deps.openHelp,
    },
  ]);
}
