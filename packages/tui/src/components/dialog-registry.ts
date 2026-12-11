/**
 * 对话框族登记：本仓库已接入统一框架的对话框清单、分类与命令。
 *
 * 规格的登记表覆盖完整产品形态；本仓库只登记真实存在的能力，
 * 未实现的宿主功能（配对、升级、工作区等）不伪造组件。
 */
import type { DialogSize } from "./dialog-stack";

export type DialogCategory =
  | "select"
  | "permission"
  | "form"
  | "integration"
  | "session"
  | "settings"
  | "viewer"
  | "system";

export interface DialogDefinition {
  readonly id: string;
  readonly title: string;
  readonly category: DialogCategory;
  readonly size: DialogSize;
  /** 与该对话框关联的命令 id。 */
  readonly commands?: readonly string[];
}

export const DIALOG_REGISTRY: readonly DialogDefinition[] = Object.freeze([
  { id: "select-model", title: "选择模型", category: "select", size: "large", commands: ["model.list"] },
  { id: "select-theme", title: "主题", category: "settings", size: "medium", commands: ["theme.switch"] },
  { id: "select-settings", title: "设置", category: "settings", size: "medium" },
  { id: "select-session", title: "会话", category: "session", size: "large" },
  { id: "select-stash", title: "暂存草稿", category: "select", size: "medium" },
  { id: "select-queue", title: "排队提示词", category: "select", size: "medium" },
  {
    id: "connect",
    title: "连接 API",
    category: "integration",
    size: "medium",
    commands: ["dialog.integration.rename", "dialog.integration.delete", "dialog.integration.copy"],
  },
  { id: "command-palette", title: "命令面板", category: "system", size: "medium", commands: ["palette.show"] },
  { id: "permission", title: "需要权限", category: "permission", size: "medium", commands: ["permission.prompt.fullscreen"] },
  { id: "question", title: "提问", category: "form", size: "medium" },
  { id: "confirm", title: "确认", category: "system", size: "medium" },
  { id: "help", title: "快捷键", category: "viewer", size: "large", commands: ["help.show"] },
]);

export function findDialog(id: string): DialogDefinition | undefined {
  return DIALOG_REGISTRY.find((dialog) => dialog.id === id);
}

export function dialogsByCategory(): ReadonlyMap<DialogCategory, readonly DialogDefinition[]> {
  const groups = new Map<DialogCategory, DialogDefinition[]>();
  for (const dialog of DIALOG_REGISTRY) {
    const list = groups.get(dialog.category) ?? [];
    list.push(dialog);
    groups.set(dialog.category, list);
  }
  return groups;
}

export function registeredDialogIds(): readonly string[] {
  return DIALOG_REGISTRY.map((dialog) => dialog.id);
}

export function dialogCommands(): readonly string[] {
  return [...new Set(DIALOG_REGISTRY.flatMap((dialog) => dialog.commands ?? []))];
}
