/**
 * 本地斜杠命令执行：把词表条目映射到宿主动作，保持 runtime-app 只做接线。
 *
 * 解析与判定来自 slash-commands；宿主通过 LocalSlashHost 提供真实能力，
 * 缺少能力的命令只给出明确反馈，不伪造效果。
 */
import type { TuiThemeName } from "./runtime-types";
import { decideSlashRun, parseSlashInput } from "./slash-commands";

export interface LocalSlashHost {
  notify(text: string): void;
  openHelp(): void;
  clearSession(): void;
  newSession(): void;
  exit(): void;
  setTheme(name: TuiThemeName): void;
  openThemeSelector(): void;
  openModelSelector(): void;
  renameSession(title: string): void;
  setModel(model: string): void;
  knownModels(): readonly string[];
  openSettings(): void;
  openConnect(): void;
  openStatus(): void;
  openDebug(): void;
  openSessions(): void;
  /** 打开技能选择器；没有可用技能时返回 false。 */
  openSkills(): boolean;
  openUsage(): void;
  stashCurrent(): void;
  popStash(): void;
  openStashList(): void;
  openQueue(): void;
  dropFirstQueued(): void;
  /** 执行转录动作；失败时已向用户说明原因，返回值只表示是否处理。 */
  runTranscript(action: string, unavailable: string): boolean;
  openTerminal(): boolean;
}

/** 返回 true 表示输入已被本地命令处理，false 表示应按普通消息继续。 */
export function runLocalSlashCommand(input: string, host: LocalSlashHost): boolean {
  const parsed = parseSlashInput(input);
  if (parsed.kind !== "command") return false;
  const { entry, argument } = parsed;
  const decision = decideSlashRun(entry, argument);
  if (decision === "passthrough") return false;
  if (decision === "missing-argument") {
    host.notify(entry.argumentMissingMessage ?? `需要参数：${entry.argumentHint ?? "参数"}`);
    return true;
  }
  switch (entry.action) {
    case "help":
      host.openHelp();
      return true;
    case "clear":
      host.clearSession();
      return true;
    case "new":
      host.newSession();
      return true;
    case "exit":
      host.exit();
      return true;
    case "themes":
      if (argument === "dark" || argument === "light" || argument === "system") {
        host.setTheme(argument);
        host.notify(`theme: ${argument}`);
      } else {
        host.openThemeSelector();
      }
      return true;
    case "models":
      if (argument.length > 0 && host.knownModels().includes(argument)) {
        host.setModel(argument);
        host.notify(`model: ${argument}`);
      } else {
        host.openModelSelector();
      }
      return true;
    case "settings":
      host.openSettings();
      return true;
    case "connect":
      host.openConnect();
      return true;
    case "sessions":
      host.openSessions();
      return true;
    case "skills":
      if (!host.openSkills()) host.notify("没有可用技能");
      return true;
    case "usage":
      host.openUsage();
      return true;
    case "status":
      host.openStatus();
      return true;
    case "debug":
      host.openDebug();
      return true;
    case "stash":
      host.stashCurrent();
      return true;
    case "stash-pop":
      host.popStash();
      return true;
    case "stash-list":
      host.openStashList();
      return true;
    case "queue":
      host.openQueue();
      return true;
    case "queue-drop":
      host.dropFirstQueued();
      return true;
    case "copy":
      return host.runTranscript("transcript.copy", "当前没有可复制的会话内容");
    case "undo":
      return host.runTranscript("transcript.undo", "当前没有可撤销的会话内容");
    case "redo":
      return host.runTranscript("transcript.redo", "当前没有可重做的会话内容");
    case "timeline":
      return host.runTranscript("transcript.timeline", "当前没有可跳转的会话消息");
    case "find":
      return host.runTranscript("transcript.find", "当前没有可查找的会话内容");
    case "terminal":
      if (!host.openTerminal()) host.notify("终端面板不可用");
      return true;
    case "rename":
      host.renameSession(argument);
      return true;
    case "cd":
      host.notify(`切换目录失败：${entry.unsupported ?? "当前宿主未提供目录切换接口"}`);
      return true;
    case "host":
      return false;
    case "unavailable":
      host.notify(`命令 /${entry.name} 在当前宿主不可用：${entry.unsupported ?? "缺少宿主能力"}`);
      return true;
  }
  return false;
}

export function resolveSlashCapabilities(session: boolean, connected: boolean) {
  return { session, connected, find: true, terminal: true };
}
