import { createCommandRegistry, type CommandRegistry } from "./keymap";

export interface ZetaCommandDeps {
  readonly onExit: () => void;
  readonly exitEnabled: () => boolean;
  readonly submitNewSession: () => void;
  readonly openModelSelector: () => void;
  readonly openThemeSelector: () => void;
  readonly openHelp: () => void;
}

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
