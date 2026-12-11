import { createCommandRegistry, type CommandRegistry } from "./keymap";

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
