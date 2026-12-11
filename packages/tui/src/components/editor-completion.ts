/**
 * 输入区补全状态机：斜杠命令、@ 提及与 /cd 目录三种来源共用导航与选择语义。
 * 异步结果以输入代次守卫，旧结果不会覆盖新输入。
 */
import { createSignal } from "solid-js";
import { filterSlashCommands, slashQuery, type SlashCommand } from "../slash";
import {
  applyMentionChip,
  createDirectoryCandidates,
  createMentionSearcher,
  filterMentionCandidates,
  findDirectoryTrigger,
  findMentionTrigger,
  mergeMentionCandidates,
  parseMentionQuery,
  toCommandCandidate,
  type CandidateItem,
  type FileSearchFn,
  type MentionSources,
} from "../candidates";

type CompletionKind = "command" | "mention" | "directory";

interface CompletionState {
  readonly open: boolean;
  readonly kind: CompletionKind | null;
  readonly items: readonly CandidateItem[];
  readonly selected: number;
  readonly emptyText: string;
  readonly searching: boolean;
  readonly failed: boolean;
  readonly confirmDelete: string | null;
}

interface EditorCompletionOptions {
  readonly commands: () => readonly SlashCommand[];
  readonly fileSearch?: FileSearchFn;
  readonly mentionSources?: () => MentionSources;
  readonly directorySearch?: (query: string) => Promise<readonly string[]> | readonly string[];
  readonly recentDirectories?: () => readonly string[];
  readonly removeRecentDirectory?: (path: string) => void;
  readonly maxVisible?: number;
  readonly separator?: string;
}

interface CompletionApplyResult {
  readonly text: string;
  readonly handled: boolean;
  readonly submitText?: string;
  readonly keepOpen?: boolean;
}

interface EditorCompletion {
  state(): CompletionState;
  update(text: string): void;
  select(index: number): void;
  next(): void;
  previous(): void;
  close(): void;
  apply(text: string, submitAfter: boolean): CompletionApplyResult;
  deleteSelected(): "armed" | "deleted" | "noop";
}

export function createEditorCompletion(options: EditorCompletionOptions): EditorCompletion {
  const maxVisible = options.maxVisible ?? 10;
  const separator = options.separator ?? (process.platform === "win32" ? "\\" : "/");
  const mentionSearcher = createMentionSearcher(options.fileSearch);
  const [open, setOpen] = createSignal(false);
  const [kind, setKind] = createSignal<CompletionKind | null>(null);
  const [items, setItems] = createSignal<readonly CandidateItem[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [searching, setSearching] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal<string | null>(null);
  let generation = 0;

  const emptyText = (): string => {
    const current = kind();
    if (current === "command") return "无匹配命令";
    if (searching()) return "搜索中";
    if (failed()) return "搜索失败，可继续输入重试";
    return current === "directory" ? "无匹配目录" : "无匹配文件、代理或引用";
  };

  const setItemsAndReset = (next: readonly CandidateItem[]): void => {
    setItems(next.slice(0, maxVisible));
    setSelected(0);
    setConfirmDelete(null);
  };

  const refreshDirectory = async (query: string, token: number): Promise<void> => {
    const recent = options.recentDirectories?.() ?? [];
    const initial = createDirectoryCandidates({ recent, subdirectories: [], query });
    setItemsAndReset(initial);
    if (options.directorySearch === undefined) return;
    setSearching(true);
    try {
      const subdirectories = await options.directorySearch(query);
      if (token !== generation) return;
      setFailed(false);
      setItemsAndReset(createDirectoryCandidates({ recent, subdirectories, query }));
    } catch {
      if (token !== generation) return;
      setFailed(true);
    } finally {
      if (token === generation) setSearching(false);
    }
  };

  const refreshMention = async (text: string, token: number): Promise<void> => {
    const trigger = findMentionTrigger(text);
    if (trigger === null) return;
    const parsed = parseMentionQuery(trigger);
    setSearching(true);
    const found = await mentionSearcher(parsed.query);
    if (token !== generation || found.stale) return;
    const merged = mergeMentionCandidates({ ...(options.mentionSources?.() ?? {}), files: found.items });
    setFailed(found.failed);
    setSearching(false);
    setItemsAndReset(filterMentionCandidates(merged, parsed.query));
  };

  return {
    state() {
      return {
        open: open(),
        kind: kind(),
        items: items(),
        selected: selected(),
        emptyText: emptyText(),
        searching: searching(),
        failed: failed(),
        confirmDelete: confirmDelete(),
      };
    },
    update(text) {
      generation += 1;
      const token = generation;
      setFailed(false);
      const directory = findDirectoryTrigger(text);
      if (directory !== null) {
        setKind("directory");
        setOpen(true);
        void refreshDirectory(directory.query, token);
        return;
      }
      if (findMentionTrigger(text) !== null && slashQuery(text) === null) {
        setKind("mention");
        setOpen(true);
        void refreshMention(text, token);
        return;
      }
      const query = slashQuery(text);
      if (query !== null) {
        setKind("command");
        setOpen(true);
        setSearching(false);
        setItemsAndReset(filterSlashCommands(options.commands(), query.prefix).map(toCommandCandidate));
        return;
      }
      setOpen(false);
      setKind(null);
      setItemsAndReset([]);
      setSearching(false);
    },
    select(index) {
      if (index === selected()) return;
      setSelected(index);
      setConfirmDelete(null);
    },
    next() {
      const size = items().length;
      if (size === 0) return;
      setSelected((index) => (index + 1) % size);
      setConfirmDelete(null);
    },
    previous() {
      const size = items().length;
      if (size === 0) return;
      setSelected((index) => (index - 1 + size) % size);
      setConfirmDelete(null);
    },
    close() {
      generation += 1;
      setOpen(false);
      setKind(null);
      setItemsAndReset([]);
      setSearching(false);
    },
    apply(text, submitAfter) {
      const item = items()[selected()];
      if (item === undefined) return { text, handled: false };
      if (kind() === "command") {
        // 必填参数（<...>）回车只补全命令名；可选参数（[...]）与无参数命令直接执行。
        const required = item.argumentHint !== undefined && item.argumentHint.trim().startsWith("<");
        if (submitAfter && !required) {
          return { text: "", handled: true, submitText: item.id };
        }
        return { text: `${item.id} `, handled: true };
      }
      if (kind() === "directory") {
        const path = item.id.slice(1);
        return { text: `${path}${submitAfter ? "" : separator}`, handled: true, keepOpen: !submitAfter };
      }
      const trigger = findMentionTrigger(text);
      if (trigger === null) return { text, handled: false };
      const parsed = parseMentionQuery(trigger);
      if (item.kind === "directory") {
        const path = item.id.slice(1);
        const tail = text.slice(trigger.end);
        return {
          text: `${text.slice(0, trigger.start)}@${path}${separator}${tail}`,
          handled: true,
          keepOpen: !submitAfter,
        };
      }
      const result = applyMentionChip(text, trigger, { path: item.id.slice(1), kind: item.kind }, {
        lineRange: parsed.lineRange,
      });
      return { text: result.text, handled: true };
    },
    deleteSelected() {
      if (kind() !== "directory") return "noop";
      const item = items()[selected()];
      if (item === undefined || item.recent !== true) return "noop";
      const path = item.id.slice(1);
      if (confirmDelete() !== path) {
        setConfirmDelete(path);
        return "armed";
      }
      setConfirmDelete(null);
      options.removeRecentDirectory?.(path);
      setItems((current) => current.filter((entry) => entry.id !== item.id));
      setSelected(0);
      return "deleted";
    },
  };
}
