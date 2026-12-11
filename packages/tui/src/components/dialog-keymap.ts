/**
 * 对话框键位登记：命令 id、默认绑定、footer 提示与层定义。
 *
 * 本模块只登记与解析，不修改键位内核；应用把生成的层交给
 * `KeymapKernel.registerLayer`，把命令描述交给 `registerCommands`。
 */
import type { LayerDefinition } from "../keymap-layers";
import type { CommandDescriptor } from "../keymap-commands";

export type DialogContext = "dialog" | "permission" | "integration" | "worktree" | "mcp" | "plugins";

export const DIALOG_COMMAND_IDS = {
  listUp: "dialog.list.up",
  listDown: "dialog.list.down",
  listPageUp: "dialog.list.page-up",
  listPageDown: "dialog.list.page-down",
  listFirst: "dialog.list.first",
  listLast: "dialog.list.last",
  listSectionPrevious: "dialog.list.section-previous",
  listSectionNext: "dialog.list.section-next",
  selectSubmit: "dialog.select.submit",
  promptSubmit: "dialog.prompt.submit",
  close: "dialog.close",
  permissionFullscreen: "permission.prompt.fullscreen",
  integrationRename: "dialog.integration.rename",
  integrationDelete: "dialog.integration.delete",
  integrationCopy: "dialog.integration.copy",
  worktreeGenerate: "dialog.worktree.generate",
  worktreeNew: "dialog.worktree.new",
  worktreeMove: "dialog.worktree.move",
  worktreeDelete: "dialog.worktree.delete",
  worktreeRefresh: "dialog.worktree.refresh",
  mcpToggle: "dialog.mcp.toggle",
  pluginError: "dialog.plugins.error",
  pluginUpdate: "dialog.plugins.update",
  pluginCheck: "dialog.plugins.check",
} as const;

export type DialogCommandId = (typeof DIALOG_COMMAND_IDS)[keyof typeof DIALOG_COMMAND_IDS];

export interface DialogKeyBinding {
  readonly context: DialogContext;
  readonly key: string;
  readonly commandId: DialogCommandId;
  /** footer 中显示的按键文本。 */
  readonly hint: string;
}

/** 对话框、权限与集成类对话框的默认绑定。 */
export const DIALOG_KEY_BINDINGS: readonly DialogKeyBinding[] = Object.freeze([
  { context: "dialog", key: "up", commandId: "dialog.list.up", hint: "↑" },
  { context: "dialog", key: "ctrl+p", commandId: "dialog.list.up", hint: "↑" },
  { context: "dialog", key: "down", commandId: "dialog.list.down", hint: "↓" },
  { context: "dialog", key: "ctrl+n", commandId: "dialog.list.down", hint: "↓" },
  { context: "dialog", key: "pageup", commandId: "dialog.list.page-up", hint: "PgUp" },
  { context: "dialog", key: "pagedown", commandId: "dialog.list.page-down", hint: "PgDn" },
  { context: "dialog", key: "home", commandId: "dialog.list.first", hint: "Home" },
  { context: "dialog", key: "end", commandId: "dialog.list.last", hint: "End" },
  { context: "dialog", key: "return", commandId: "dialog.select.submit", hint: "Enter" },
  { context: "dialog", key: "escape", commandId: "dialog.close", hint: "Esc" },
  { context: "permission", key: "ctrl+f", commandId: "permission.prompt.fullscreen", hint: "Ctrl+F" },
  { context: "integration", key: "ctrl+r", commandId: "dialog.integration.rename", hint: "Ctrl+R" },
  { context: "integration", key: "ctrl+d", commandId: "dialog.integration.delete", hint: "Ctrl+D" },
  { context: "integration", key: "tab", commandId: "dialog.integration.copy", hint: "Tab" },
  { context: "worktree", key: "tab", commandId: "dialog.worktree.generate", hint: "Tab" },
  { context: "worktree", key: "ctrl+a", commandId: "dialog.worktree.new", hint: "Ctrl+A" },
  { context: "worktree", key: "ctrl+m", commandId: "dialog.worktree.move", hint: "Ctrl+M" },
  { context: "worktree", key: "ctrl+d", commandId: "dialog.worktree.delete", hint: "Ctrl+D" },
  { context: "worktree", key: "ctrl+r", commandId: "dialog.worktree.refresh", hint: "Ctrl+R" },
  { context: "mcp", key: "space", commandId: "dialog.mcp.toggle", hint: "Space" },
  { context: "plugins", key: "space", commandId: "dialog.plugins.error", hint: "Space" },
  { context: "plugins", key: "ctrl+u", commandId: "dialog.plugins.update", hint: "Ctrl+U" },
  { context: "plugins", key: "ctrl+r", commandId: "dialog.plugins.check", hint: "Ctrl+R" },
]);

export function dialogBindings(context: DialogContext): readonly DialogKeyBinding[] {
  return DIALOG_KEY_BINDINGS.filter((binding) => binding.context === context);
}

export function dialogShortcuts(commandId: string): readonly string[] {
  const seen: string[] = [];
  for (const binding of DIALOG_KEY_BINDINGS) {
    if (binding.commandId === commandId && !seen.includes(binding.hint)) seen.push(binding.hint);
  }
  return seen;
}

/** footer 提示：命令绑定的按键文本；无绑定时为空串（动作项应隐藏）。 */
export function dialogShortcut(commandId: string): string {
  return dialogShortcuts(commandId).join("/");
}

export function dialogCommandIds(): readonly DialogCommandId[] {
  return [...new Set(DIALOG_KEY_BINDINGS.map((binding) => binding.commandId))];
}

export interface DialogLayerOptions {
  readonly id?: string;
  readonly priority?: number;
  readonly active?: () => boolean;
}

/**
 * 为一个对话框上下文生成键位层。只有 `handlers` 中存在的命令才注册，
 * 从而允许各对话框只接入自己支持的按键。
 */
export function createDialogKeymapLayer(
  context: DialogContext,
  handlers: Readonly<Record<string, (() => boolean | void) | undefined>>,
  options: DialogLayerOptions = {},
): LayerDefinition {
  const bindings = dialogBindings(context)
    .filter((binding) => handlers[binding.commandId] !== undefined)
    .map((binding) => ({ key: binding.key, cmd: binding.commandId }));
  const commands = Object.entries(handlers)
    .filter((entry): entry is [string, () => boolean | void] => entry[1] !== undefined)
    .map(([id, run]) => ({ id, run }));
  return {
    id: options.id ?? `dialog:${context}`,
    mode: "dialog",
    priority: options.priority ?? 100,
    ...(options.active !== undefined ? { enabled: options.active } : {}),
    commands,
    bindings,
  };
}

/** 生成可交给命令注册表的描述；run 由调用方提供。 */
export function createDialogCommandDescriptors(
  run: (commandId: DialogCommandId) => boolean | void,
  titles: Partial<Record<DialogCommandId, string>> = {},
): readonly CommandDescriptor[] {
  const defaultTitles: Record<string, string> = {
    "dialog.list.up": "上一个选项",
    "dialog.list.down": "下一个选项",
    "dialog.list.page-up": "上翻一页",
    "dialog.list.page-down": "下翻一页",
    "dialog.list.first": "第一个选项",
    "dialog.list.last": "最后一个选项",
    "dialog.list.section-previous": "上一个分区",
    "dialog.list.section-next": "下一个分区",
    "dialog.select.submit": "确认当前选项",
    "dialog.prompt.submit": "提交输入",
    "dialog.close": "关闭对话框",
    "permission.prompt.fullscreen": "切换权限提示全屏",
    "dialog.integration.rename": "重命名账户",
    "dialog.integration.delete": "删除账户",
    "dialog.integration.copy": "复制授权链接",
    "dialog.worktree.generate": "生成工作树名称",
    "dialog.worktree.new": "新建工作树",
    "dialog.worktree.move": "移动会话",
    "dialog.worktree.delete": "删除工作树",
    "dialog.worktree.refresh": "刷新工作树",
    "dialog.mcp.toggle": "启用或停用服务",
    "dialog.plugins.error": "查看插件错误",
    "dialog.plugins.update": "更新插件",
    "dialog.plugins.check": "检查插件更新",
  };
  return dialogCommandIds().map((id) => ({
    id,
    title: titles[id] ?? defaultTitles[id] ?? id,
    group: "对话框",
    run: () => run(id),
  }));
}
