/**
 * 消息操作：复制、完整转录导出、撤销/重做（回退标记）、分叉请求与重命名。
 *
 * 纯逻辑集中在这里，副作用（剪贴板、文件、会话跳转）由调用方注入，
 * 便于在无法触达宿主 API 时给出明确提示而不是静默失败。
 */
import type { TimelineDisplayEntry } from "./timeline";
import { summarizeMessage } from "./transcript-navigation";

export type CopyFailure = "no-messages" | "no-text" | "clipboard-failed";

export type CopyResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: CopyFailure };

export function messageCopyText(entry: TimelineDisplayEntry): string | undefined {
  if (entry.kind === "user") return entry.text;
  if (entry.kind === "assistant") return entry.text;
  if (entry.kind === "notice") return entry.text;
  if (entry.kind === "compaction") return entry.summary;
  return undefined;
}

/** 复制最后一条助手消息：无消息与有消息但无文本是两种不同提示（M-04）。 */
export function lastAssistantCopyText(entries: readonly TimelineDisplayEntry[]): CopyResult {
  const assistants = entries.filter((entry) => entry.kind === "assistant");
  if (assistants.length === 0) return { ok: false, reason: "no-messages" };
  const last = assistants[assistants.length - 1]!;
  if (last.kind !== "assistant" || last.text.trim().length === 0) return { ok: false, reason: "no-text" };
  return { ok: true, text: last.text };
}

export function copyFailureMessage(reason: CopyFailure): string {
  switch (reason) {
    case "no-messages":
      return "没有可复制的消息";
    case "no-text":
      return "最后一条助手消息没有文本内容";
    case "clipboard-failed":
      return "复制失败：剪贴板不可用";
  }
}

export function sessionIdCopyText(sessionId: string | undefined): CopyResult {
  if (sessionId === undefined || sessionId.trim().length === 0) return { ok: false, reason: "no-messages" };
  return { ok: true, text: sessionId };
}

export type ExportFormat = "markdown" | "json";

export interface ExportOptions {
  readonly format: ExportFormat;
  /** Markdown 是否包含思考。 */
  readonly includeThinking?: boolean;
  /** Markdown 是否包含工具输入输出。 */
  readonly includeTools?: boolean;
  /** JSON 是否脱敏（去掉绝对路径与密钥样式字段）。 */
  readonly redact?: boolean;
}

function redactText(text: string): string {
  return text
    .replace(/[A-Za-z]:\\[^\s"']+/g, "<path>")
    .replace(/\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g, "<path>")
    .replace(/\b(?:sk|pk|api)[-_][A-Za-z0-9_-]{8,}\b/g, "<redacted>");
}

function markdownEntry(entry: TimelineDisplayEntry, options: ExportOptions): string[] {
  switch (entry.kind) {
    case "user":
      return [`## 用户\n\n${entry.text}`, ""];
    case "assistant": {
      const lines: string[] = [];
      if (options.includeThinking === true && entry.thinking.trim().length > 0) {
        lines.push("> 思考", ...entry.thinking.split("\n").map((line) => `> ${line}`), "");
      }
      if (entry.text.trim().length > 0) lines.push(`## 助手\n\n${entry.text}`, "");
      return lines;
    }
    case "tool": {
      if (options.includeTools !== true) return [];
      const body = entry.result === undefined ? "" : `\n\n` + String(JSON.stringify(entry.result) ?? "");
      return [`### 工具 ${entry.name}（${entry.status}）${body}`, ""];
    }
    case "tool-group": {
      if (options.includeTools !== true) return [];
      return [`### 工具组 ${entry.label}（${entry.count} 项）`, ""];
    }
    case "group":
      return entry.children.flatMap((child) => markdownEntry(child, options));
    case "notice":
      return [`> ${entry.text}`, ""];
    case "compaction":
      return entry.summary !== undefined ? [`> 压缩：${entry.summary}`, ""] : [];
  }
}

function jsonEntry(entry: TimelineDisplayEntry): unknown {
  return entry;
}

/** 按导出格式生成完整转录文本。 */
export function exportTranscript(
  entries: readonly TimelineDisplayEntry[],
  options: ExportOptions,
): string {
  if (options.format === "json") {
    const payload = {
      version: 1,
      entries: entries.map((entry) => jsonEntry(entry)),
    };
    const text = JSON.stringify(payload, null, 2);
    return options.redact === true ? redactText(text) : text;
  }
  const blocks = entries.flatMap((entry) => markdownEntry(entry, options));
  const body = blocks.join("\n").trimEnd();
  return `# 会话转录\n\n${body}\n`;
}

export function exportExtension(format: ExportFormat): string {
  return format === "json" ? ".json" : ".md";
}

/** 文件名含随机标识与扩展名。 */
export function exportFileName(
  now: number,
  random: string,
  format: ExportFormat,
): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
  return `transcript-${stamp}-${random}${exportExtension(format)}`;
}

export interface RevertState {
  /** 回退点：该下标及之后的条目被回退横幅汇总；undefined 表示无回退标记。 */
  readonly revertAt?: number;
}

export interface UndoResult {
  readonly state: RevertState;
  readonly entryIndex?: number;
  readonly prompt?: string;
}

/** 撤销目标：回退点之前最近一条有文本的用户消息（M-08）。 */
export function findUndoTarget(
  entries: readonly TimelineDisplayEntry[],
  revertAt: number,
): number | undefined {
  for (let index = Math.min(revertAt, entries.length) - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.kind === "user" && entry.text.trim().length > 0) return index;
  }
  return undefined;
}

export function undo(entries: readonly TimelineDisplayEntry[], state: RevertState): UndoResult {
  const limit = state.revertAt ?? entries.length;
  const target = findUndoTarget(entries, limit);
  if (target === undefined) return { state };
  const entry = entries[target];
  return {
    state: { revertAt: target },
    entryIndex: target,
    prompt: entry?.kind === "user" ? entry.text : undefined,
  };
}

/** 重做：只在存在回退标记时可用；清除标记并恢复消息。 */
export function redo(state: RevertState): RevertState {
  if (state.revertAt === undefined) return state;
  return {};
}

export function canRedo(state: RevertState): boolean {
  return state.revertAt !== undefined;
}

export interface RevertBanner {
  readonly count: number;
  readonly summary: string;
  readonly redoHint: string;
}

/** 回退横幅：汇总回退点之后的消息，并给出重做提示。 */
export function revertBanner(
  entries: readonly TimelineDisplayEntry[],
  state: RevertState,
  redoKey = "ctrl+x r",
): RevertBanner | undefined {
  if (state.revertAt === undefined) return undefined;
  const after = entries.slice(state.revertAt);
  if (after.length === 0) return undefined;
  const first = after.find((entry) => entry.kind === "user") ?? after[0]!;
  const text = first.kind === "user" ? first.text : first.kind === "assistant" ? first.text : "";
  return {
    count: after.length,
    summary: summarizeMessage(text) || `${after.length} 条消息`,
    redoHint: `${redoKey} 重做`,
  };
}

export interface ForkRequest {
  readonly entryIndex: number;
  readonly prompt: string;
}

/** 分叉：只对用户消息可用；新会话输入区恢复该提示词（M-10）。 */
export function forkRequest(
  entries: readonly TimelineDisplayEntry[],
  entryIndex: number,
): ForkRequest | undefined {
  const entry = entries[entryIndex];
  if (entry?.kind !== "user") return undefined;
  return { entryIndex, prompt: entry.text };
}

export interface RenameResult {
  readonly title?: string;
  readonly auto: boolean;
}

/** 重命名：空标题请求自动生成（M-11）。 */
export function normalizeRenameTitle(input: string): RenameResult {
  const title = input.trim();
  return title.length === 0 ? { auto: true } : { title, auto: false };
}
