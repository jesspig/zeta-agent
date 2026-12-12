/**
 * 斜杠命令词表：命令名、别名、参数提示、可用条件与执行类别的唯一来源。
 *
 * 补全列表从同一张表派生（正式名与每个别名各成一行），运行时解析也复用该表；
 * 命令对照表由 renderSlashCommandTable 生成，避免文档与实现分叉。
 */
import type { SlashCommand } from "./slash";

export type SlashCapability =
  | "session"
  | "connected"
  | "variants"
  | "speed"
  | "updater"
  | "terminal"
  | "find"
  | "editor"
  | "restart"
  | "highlights";

export interface SlashCapabilities {
  readonly session?: boolean;
  readonly connected?: boolean;
  readonly variants?: boolean;
  readonly speed?: boolean;
  readonly updater?: boolean;
  readonly terminal?: boolean;
  readonly find?: boolean;
  readonly editor?: boolean;
  readonly restart?: boolean;
  readonly highlights?: boolean;
}

/** 执行类别：本地动作、转发宿主、参数处理或尚未接入的宿主能力。 */
export type SlashAction =
  | "help"
  | "clear"
  | "new"
  | "exit"
  | "themes"
  | "models"
  | "settings"
  | "connect"
  | "stash"
  | "stash-pop"
  | "stash-list"
  | "queue"
  | "queue-drop"
  | "copy"
  | "undo"
  | "redo"
  | "timeline"
  | "find"
  | "terminal"
  | "cd"
  | "rename"
  | "sessions"
  | "skills"
  | "status"
  | "usage"
  | "debug"
  | "host"
  | "unavailable";

export interface SlashCommandEntry {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly argumentHint?: string;
  readonly description: string;
  readonly group: string;
  readonly action: SlashAction;
  /** 声明参数的命令可直接以「/名 参数」提交；未声明的命令带尾随文字时按普通消息发送。 */
  readonly acceptsArgument?: boolean;
  readonly argumentRequired?: boolean;
  readonly argumentMissingMessage?: string;
  readonly requires?: SlashCapability;
  /** 宿主能力缺失的原因；action 为 unavailable 时用于说明。 */
  readonly unsupported?: string;
  /** 本项目在基线词表之外的扩展命令。 */
  readonly extension?: boolean;
}

const CAPABILITY_LABEL: Readonly<Record<SlashCapability, string>> = {
  session: "已打开会话",
  connected: "已连接集成",
  variants: "模型有变体",
  speed: "模型有多种速度",
  updater: "更新器可用",
  terminal: "终端能力可用",
  find: "查找功能开启",
  editor: "已配置外部编辑器",
  restart: "客户端支持重启",
  highlights: "有版本亮点数据",
};

export const SLASH_COMMAND_TABLE: readonly SlashCommandEntry[] = Object.freeze([
  { name: "sessions", aliases: ["resume", "continue"], description: "打开会话列表并切换会话", group: "会话", action: "sessions", requires: "session" },
  { name: "new", description: "回到首页并新建会话", group: "会话", action: "new" },
  { name: "clear", description: "关闭当前会话标签并回首页", group: "会话", action: "clear" },
  { name: "open", aliases: ["projects", "project"], description: "在会话与项目间切换", group: "会话", action: "unavailable", unsupported: "会话或项目选择器未接入运行时" },
  { name: "models", aliases: ["model"], argumentHint: "[model]", description: "选择当前模型", group: "模型", action: "models", acceptsArgument: true, extension: true },
  { name: "agents", description: "选择当前代理", group: "模型", action: "unavailable", unsupported: "代理选择器未接入运行时" },
  { name: "usage", description: "查看用量与额度", group: "模型", action: "usage" },
  { name: "mcps", description: "管理外部工具服务器", group: "集成", action: "unavailable", unsupported: "外部工具服务器列表未接入运行时" },
  { name: "variants", aliases: ["thinking", "effort"], description: "选择模型变体", group: "模型", action: "unavailable", requires: "variants", unsupported: "模型变体列表未接入运行时" },
  { name: "speed", aliases: ["fast"], description: "选择模型速度", group: "模型", action: "unavailable", requires: "speed", unsupported: "模型速度列表未接入运行时" },
  { name: "connect", aliases: ["login", "auth"], description: "连接集成并配置访问凭据", group: "集成", action: "connect" },
  { name: "highlights", description: "查看版本亮点", group: "外观", action: "unavailable", requires: "highlights", unsupported: "版本亮点数据未接入运行时" },
  { name: "settings", description: "打开设置", group: "系统", action: "settings" },
  { name: "status", description: "查看服务状态", group: "系统", action: "status" },
  { name: "update", description: "检查并安装更新", group: "系统", action: "unavailable", requires: "updater", unsupported: "更新器未接入运行时" },
  { name: "pair", aliases: ["web"], description: "配对其它设备", group: "集成", action: "unavailable", unsupported: "设备配对流程未接入运行时" },
  { name: "restart", description: "重启客户端", group: "系统", action: "unavailable", requires: "restart", unsupported: "客户端重启能力未接入运行时" },
  { name: "reload", description: "重载配置", group: "系统", action: "unavailable", unsupported: "配置重载接口未接入运行时" },
  { name: "debug", description: "查看调试信息", group: "系统", action: "debug" },
  { name: "themes", aliases: ["theme"], argumentHint: "[system|dark|light]", description: "选择配色主题", group: "外观", action: "themes", acceptsArgument: true, extension: true },
  { name: "help", description: "显示帮助与快捷键", group: "系统", action: "help" },
  { name: "exit", aliases: ["quit", "q"], description: "退出应用", group: "系统", action: "exit" },
  { name: "rename", argumentHint: "[title]", description: "重命名当前会话；空白标题自动生成", group: "会话", action: "rename", acceptsArgument: true, requires: "session" },
  { name: "timeline", description: "打开消息跳转列表", group: "会话", action: "timeline", requires: "session" },
  { name: "find", description: "在会话内查找", group: "会话", action: "find", requires: "find" },
  { name: "fork", description: "从会话或消息分叉", group: "会话", action: "unavailable", requires: "session", unsupported: "分叉宿主接口未接入运行时" },
  { name: "compact", description: "压缩会话上下文", group: "会话", action: "host", requires: "session" },
  { name: "undo", description: "撤销最近一条用户消息", group: "会话", action: "undo", requires: "session" },
  { name: "redo", description: "恢复被回退的消息", group: "会话", action: "redo", requires: "session" },
  { name: "copy", description: "复制最后一条助手消息", group: "会话", action: "copy", requires: "session" },
  { name: "export", description: "导出当前会话", group: "会话", action: "host", requires: "session" },
  { name: "terminal", description: "打开终端面板", group: "系统", action: "terminal", requires: "terminal" },
  { name: "diff", description: "打开差异查看器", group: "系统", action: "unavailable", unsupported: "差异查看器未接入运行时" },
  { name: "plugins", description: "管理插件", group: "系统", action: "unavailable", unsupported: "插件管理对话框未接入运行时" },
  { name: "stats", description: "查看使用统计", group: "系统", action: "unavailable", unsupported: "使用统计页未接入运行时" },
  { name: "btw", argumentHint: "[question]", description: "就当前会话旁问一个问题", group: "会话", action: "unavailable", acceptsArgument: true, requires: "session", unsupported: "旁问接口未接入运行时" },
  { name: "worktrees", description: "管理并行工作目录", group: "系统", action: "unavailable", unsupported: "工作区管理对话框未接入运行时" },
  { name: "skills", description: "选择技能并插入芯片", group: "系统", action: "skills" },
  { name: "cd", argumentHint: "<directory>", description: "切换工作目录", group: "系统", action: "cd", acceptsArgument: true, argumentRequired: true, argumentMissingMessage: "需要目录", unsupported: "当前宿主未提供目录切换接口" },
  { name: "editor", description: "用外部编辑器编辑当前输入", group: "系统", action: "unavailable", requires: "editor", unsupported: "外部编辑器未接入运行时" },
  { name: "stash", description: "暂存当前草稿", group: "草稿", action: "stash", extension: true },
  { name: "stash-pop", description: "取回最近暂存", group: "草稿", action: "stash-pop", extension: true },
  { name: "stash-list", description: "列出暂存草稿", group: "草稿", action: "stash-list", extension: true },
  { name: "queue", description: "查看排队提示词", group: "草稿", action: "queue", extension: true },
  { name: "queue-drop", description: "撤销最早排队项", group: "草稿", action: "queue-drop", extension: true },
]);

const COMMAND_INDEX = new Map<string, SlashCommandEntry>();
for (const entry of SLASH_COMMAND_TABLE) {
  for (const name of slashNames(entry)) {
    if (COMMAND_INDEX.has(name)) throw new Error("SLASH_CONFLICT: 斜杠命令或别名重复 " + name);
    COMMAND_INDEX.set(name, entry);
  }
}

/** 正式名在前，别名按声明顺序在后。 */
export function slashNames(entry: SlashCommandEntry): readonly string[] {
  return [entry.name, ...(entry.aliases ?? [])];
}

export function resolveSlashCommand(name: string): SlashCommandEntry | undefined {
  return COMMAND_INDEX.get(name) ?? COMMAND_INDEX.get(name.toLowerCase());
}

export type SlashInput =
  | { readonly kind: "none" }
  | { readonly kind: "command"; readonly entry: SlashCommandEntry; readonly name: string; readonly argument: string }
  | { readonly kind: "unknown"; readonly name: string; readonly argument: string };

const SLASH_INPUT = /^\/([A-Za-z0-9_-]+)(?::|\s+)?([\s\S]*)$/;

/** 只解析第一字符为斜杠的输入；命令名与参数以一个空白分隔，参数保留内部空白。 */
export function parseSlashInput(text: string): SlashInput {
  if (!text.startsWith("/")) return { kind: "none" };
  const match = SLASH_INPUT.exec(text);
  if (match === null) return { kind: "none" };
  const name = match[1] ?? "";
  const argument = (match[2] ?? "").trim();
  const entry = resolveSlashCommand(name);
  if (entry === undefined) return { kind: "unknown", name, argument };
  return { kind: "command", entry, name, argument };
}

export type SlashRunDecision = "run" | "passthrough" | "missing-argument";

/** 无参数命令带尾随文字时不执行，按普通消息发送；声明参数的命令反之。 */
export function decideSlashRun(entry: SlashCommandEntry, argument: string): SlashRunDecision {
  const value = argument.trim();
  if (entry.argumentRequired === true && value.length === 0) return "missing-argument";
  if (value.length > 0 && entry.acceptsArgument !== true) return "passthrough";
  return "run";
}

export function isSlashAvailable(entry: SlashCommandEntry, caps: SlashCapabilities = {}): boolean {
  if (entry.requires !== undefined && caps[entry.requires] !== true) return false;
  return entry.action !== "unavailable";
}

export function availableSlashCommands(caps: SlashCapabilities = {}): readonly SlashCommandEntry[] {
  return SLASH_COMMAND_TABLE.filter((entry) => isSlashAvailable(entry, caps));
}

/** 补全行：正式名与每个别名各一行，按显示名排序。 */
export function availableSlashRows(caps: SlashCapabilities = {}): readonly SlashCommand[] {
  const rows: SlashCommand[] = [];
  for (const entry of availableSlashCommands(caps)) {
    for (const name of slashNames(entry)) {
      rows.push({
        name,
        description: entry.description,
        ...(entry.argumentHint === undefined ? {} : { argumentHint: entry.argumentHint }),
      });
    }
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** 把插件提供的命令展开为正式名加别名行，并去重。 */
export function expandSlashCommands(commands: readonly SlashCommand[]): readonly SlashCommand[] {
  const rows: SlashCommand[] = [];
  for (const command of commands) {
    for (const name of [command.name, ...(command.aliases ?? [])]) {
      rows.push({
        name,
        description: command.description,
        ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      });
    }
  }
  return rows;
}

function tableCondition(entry: SlashCommandEntry): string {
  return entry.requires === undefined ? "总是" : "需要" + CAPABILITY_LABEL[entry.requires];
}

function tableStatus(entry: SlashCommandEntry): string {
  if (entry.action === "host") return "转发宿主";
  if (entry.unsupported !== undefined) {
    return entry.action === "cd" ? "参数校验；宿主未接入目录切换" : "未接入：" + entry.unsupported;
  }
  return "本地实现";
}

/** 生成命令对照表（Markdown）；默认覆盖整张词表。 */
export function renderSlashCommandTable(entries: readonly SlashCommandEntry[] = SLASH_COMMAND_TABLE): string {
  const lines = [
    "| 命令 | 别名 | 参数 | 分组 | 可用条件 | 执行状态 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const entry of entries) {
    const aliases = (entry.aliases ?? []).map((alias) => "`/" + alias + "`").join("、") || "—";
    const argument = entry.argumentHint === undefined ? "—" : "`" + entry.argumentHint + "`";
    const name = "`/" + entry.name + "`" + (entry.extension === true ? "（扩展）" : "");
    lines.push("| " + name + " | " + aliases + " | " + argument + " | " + entry.group + " | " + tableCondition(entry) + " | " + tableStatus(entry) + " |");
  }
  return lines.join("\n");
}

/** 合并内置可用命令与插件命令，按名去重并排序。 */
export function buildSlashCatalog(
  capabilities: SlashCapabilities,
  pluginCommands: readonly SlashCommand[] = [],
): readonly SlashCommand[] {
  const rows = [...availableSlashRows(capabilities)];
  const seen = new Set(rows.map((command) => command.name));
  for (const command of expandSlashCommands(pluginCommands)) {
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    rows.push(command);
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}