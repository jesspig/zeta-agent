/**
 * 统一命令目录：命令面板、帮助、footer 提示与覆盖率报告都从同一份元数据派生。
 *
 * 搜索按字段加权：标题 > 分组 > 补充文本（命令标识、描述、关键词），
 * 归一化到 0..1 后使用 0.7 阈值。未输入搜索词时，建议命令复制到顶部“建议”组。
 */
import { fuzzyScore } from "./completion";

export type CommandContext = "global" | "session" | "tabs" | "panel" | "palette";

export const COMMAND_CONTEXTS: readonly CommandContext[] = ["global", "session", "tabs", "panel", "palette"];
export const SEARCH_THRESHOLD = 0.7;

export interface CatalogSlash {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly arguments?: string;
}

export interface CatalogQueryContext {
  readonly context: CommandContext;
  readonly hasSessions?: boolean;
  readonly onSessionPage?: boolean;
  readonly connected?: boolean;
  readonly tabsEnabled?: boolean;
}

export interface CatalogCommand {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly description?: string;
  readonly contexts?: readonly CommandContext[];
  readonly panel?: boolean;
  readonly help?: boolean;
  readonly footer?: boolean;
  readonly slash?: CatalogSlash;
  readonly shortcuts?: readonly string[];
  readonly keywords?: readonly string[];
  readonly suggest?: boolean | ((ctx: CatalogQueryContext) => boolean);
  readonly enabled?: (ctx: CatalogQueryContext) => boolean;
  readonly hidden?: boolean;
  readonly run?: (input?: string) => boolean | void | Promise<boolean | void>;
}

export interface PaletteEntry {
  readonly command: CatalogCommand;
  readonly group: string;
  readonly shortcuts: readonly string[];
  readonly suggested: boolean;
  readonly score: number;
  readonly disabled: boolean;
}

export interface PaletteSection {
  readonly title: string;
  readonly entries: readonly PaletteEntry[];
}

export interface HelpEntry {
  readonly id: string;
  readonly title: string;
  readonly shortcuts: readonly string[];
}

export interface HelpSection {
  readonly id: string;
  readonly title: string;
  readonly entries: readonly HelpEntry[];
}

export interface FooterHint {
  readonly id: string;
  readonly label: string;
  readonly shortcuts: readonly string[];
}

export interface WhichKeyEntry {
  readonly key: string;
  readonly title: string;
}

export interface CoverageEntry {
  readonly id: string;
  readonly title: string;
  readonly channels: readonly ("palette" | "help" | "footer" | "shortcut")[];
  readonly covered: boolean;
}

export interface CoverageReport {
  readonly total: number;
  readonly covered: number;
  readonly percent: number;
  readonly missing: readonly string[];
  readonly entries: readonly CoverageEntry[];
}

export interface CommandCatalog {
  all(): readonly CatalogCommand[];
  resolve(id: string): CatalogCommand | undefined;
  reachable(ctx: CatalogQueryContext): readonly CatalogCommand[];
  palette(ctx: CatalogQueryContext, query?: string): readonly PaletteSection[];
  paletteFlat(ctx: CatalogQueryContext, query?: string): readonly PaletteEntry[];
  help(ctx: CatalogQueryContext): readonly HelpSection[];
  footerHints(ctx: CatalogQueryContext, limit?: number): readonly FooterHint[];
  whichKey(prefix: string, ctx: CatalogQueryContext): readonly WhichKeyEntry[];
  coverage(): CoverageReport;
}

export class CatalogConflictError extends Error {
  readonly code = "KEYMAP_CONFLICT" as const;
  constructor(id: string) {
    super("KEYMAP_CONFLICT: 命令 id \"" + id + "\" 已注册");
    this.name = "CatalogConflictError";
  }
}

const CONTEXT_LABEL: Readonly<Record<CommandContext, string>> = {
  global: "通用",
  session: "会话",
  tabs: "标签",
  panel: "右栏",
  palette: "命令面板",
};

function fieldScore(query: string, text: string, weight: number): number {
  if (text.length === 0) return 0;
  const q = query.toLowerCase();
  const value = text.toLowerCase();
  let base: number;
  if (value === q || value.startsWith(q) || value.includes(q)) base = 1;
  else {
    const fuzzy = fuzzyScore(q, value);
    base = fuzzy < 0 ? 0 : Math.min(0.85, fuzzy / (q.length * 3 + 5));
  }
  return base * weight;
}

export function commandMatchScore(query: string, command: CatalogCommand): number {
  const trimmed = query.trim();
  if (trimmed.length === 0) return 1;
  const extra = [command.id, command.description ?? "", ...(command.keywords ?? [])].join(" ");
  return Math.max(
    fieldScore(trimmed, command.title, 1),
    fieldScore(trimmed, command.group, 0.85),
    fieldScore(trimmed, extra, 0.7),
  );
}

function isSuggested(command: CatalogCommand, ctx: CatalogQueryContext): boolean {
  if (typeof command.suggest === "function") return command.suggest(ctx);
  return command.suggest === true;
}

function contextsOf(command: CatalogCommand): readonly CommandContext[] {
  return command.contexts ?? ["global"];
}

export function createCommandCatalog(commands: readonly CatalogCommand[]): CommandCatalog {
  const byId = new Map<string, CatalogCommand>();
  for (const command of commands) {
    if (byId.has(command.id)) throw new CatalogConflictError(command.id);
    byId.set(command.id, command);
  }
  const ordered = [...commands];

  const allows = (command: CatalogCommand, ctx: CatalogQueryContext): boolean => {
    const contexts = contextsOf(command);
    if (contexts.includes(ctx.context) || contexts.includes("global")) return true;
    const nested = ctx.context === "tabs" || ctx.context === "panel";
    return nested && contexts.includes("session");
  };

  const reachable = (ctx: CatalogQueryContext): readonly CatalogCommand[] =>
    ordered.filter((command) => allows(command, ctx) && (command.enabled?.(ctx) ?? true));

  const entryFor = (command: CatalogCommand, ctx: CatalogQueryContext, suggested: boolean, score: number): PaletteEntry => ({
    command,
    group: command.group,
    shortcuts: command.shortcuts ?? [],
    suggested,
    score,
    disabled: command.enabled !== undefined && !command.enabled(ctx),
  });

  const paletteFlat = (ctx: CatalogQueryContext, query = ""): readonly PaletteEntry[] => {
    const visible = reachable(ctx).filter((command) => command.panel !== false && command.hidden !== true);
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      const suggested = visible.filter((command) => isSuggested(command, ctx));
      const rest = visible.filter((command) => !suggested.includes(command));
      return [
        ...suggested.map((command) => entryFor(command, ctx, true, 1)),
        ...rest.map((command) => entryFor(command, ctx, false, 1)),
      ];
    }
    return visible
      .map((command) => ({ command, score: commandMatchScore(trimmed, command) }))
      .filter((item) => item.score >= SEARCH_THRESHOLD)
      .sort((a, b) => b.score - a.score)
      .map((item) => entryFor(item.command, ctx, false, item.score));
  };

  const palette = (ctx: CatalogQueryContext, query = ""): readonly PaletteSection[] => {
    const entries = paletteFlat(ctx, query);
    if (entries.length === 0) return [];
    const sections: PaletteSection[] = [];
    const suggested = entries.filter((entry) => entry.suggested);
    if (suggested.length > 0) sections.push({ title: "建议", entries: suggested });
    const rest = entries.filter((entry) => !entry.suggested);
    if (query.trim().length > 0) {
      if (rest.length > 0) sections.push({ title: "结果", entries: rest });
      return sections;
    }
    const groups = new Map<string, PaletteEntry[]>();
    for (const entry of rest) {
      const list = groups.get(entry.group) ?? [];
      list.push(entry);
      groups.set(entry.group, list);
    }
    for (const [title, list] of groups) sections.push({ title, entries: list });
    return sections;
  };

  const help = (ctx: CatalogQueryContext): readonly HelpSection[] => {
    const sections: HelpSection[] = [];
    for (const context of COMMAND_CONTEXTS) {
      const entries = reachable(ctx).filter(
        (command) =>
          command.help !== false &&
          command.hidden !== true &&
          contextsOf(command)[0] === context,
      );
      if (entries.length === 0) continue;
      sections.push({
        id: context,
        title: CONTEXT_LABEL[context],
        entries: entries.map((command) => ({
          id: command.id,
          title: command.title,
          shortcuts: command.shortcuts ?? [],
        })),
      });
    }
    return sections;
  };

  const footerHints = (ctx: CatalogQueryContext, limit = 4): readonly FooterHint[] => {
    const candidates = reachable(ctx).filter(
      (command) => command.footer !== false && command.hidden !== true && (command.shortcuts?.length ?? 0) > 0,
    );
    const specific = candidates.filter((command) => !contextsOf(command).includes("global"));
    const global = candidates.filter((command) => contextsOf(command).includes("global"));
    return [...specific, ...global]
      .slice(0, Math.max(0, limit))
      .map((command) => ({ id: command.id, label: command.title, shortcuts: command.shortcuts ?? [] }));
  };

  const whichKey = (prefix: string, ctx: CatalogQueryContext): readonly WhichKeyEntry[] => {
    const normalized = prefix.toLowerCase();
    if (normalized.length === 0) return [];
    const entries: WhichKeyEntry[] = [];
    for (const command of reachable(ctx)) {
      for (const shortcut of command.shortcuts ?? []) {
        const lower = shortcut.toLowerCase();
        if (!lower.startsWith(normalized)) continue;
        const rest = shortcut.slice(prefix.length);
        if (rest.length === 0) continue;
        entries.push({ key: rest, title: command.title });
        break;
      }
    }
    return entries;
  };

  const coverage = (): CoverageReport => {
    const entries = ordered.map((command) => {
      const channels: ("palette" | "help" | "footer" | "shortcut")[] = [];
      if (command.hidden !== true) {
        if (command.panel !== false) channels.push("palette");
        if (command.help !== false) channels.push("help");
        if (command.footer !== false && (command.shortcuts?.length ?? 0) > 0) channels.push("footer");
        if ((command.shortcuts?.length ?? 0) > 0) channels.push("shortcut");
      }
      return { id: command.id, title: command.title, channels, covered: channels.length > 0 };
    });
    const covered = entries.filter((entry) => entry.covered).length;
    return {
      total: entries.length,
      covered,
      percent: entries.length === 0 ? 100 : Math.round((covered / entries.length) * 100),
      missing: entries.filter((entry) => !entry.covered).map((entry) => entry.id),
      entries,
    };
  };

  return {
    all: () => [...ordered],
    resolve: (id) => byId.get(id),
    reachable,
    palette,
    paletteFlat,
    help,
    footerHints,
    whichKey,
    coverage,
  };
}
