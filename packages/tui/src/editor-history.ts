interface History {
  readonly size: number;
  push(entry: string): void;
  previous(draft?: string): string | null;
  next(): string | null;
  entries(): readonly string[];
  currentDraft(): string | null;
}

export function createHistory(limit = 100): History {
  const entries: string[] = [];
  let cursor = -1;
  let draft: string | null = null;
  let navigated = false;

  function push(entry: string): void {
    if (typeof entry !== "string") throw new Error("HISTORY_ENTRY_INVALID");
    if (entries.at(-1) === entry) {
      cursor = entries.length - 1;
      draft = null;
      navigated = false;
      return;
    }
    entries.push(entry);
    while (entries.length > limit) entries.shift();
    cursor = entries.length - 1;
    draft = null;
    navigated = false;
  }

  function previous(currentDraft?: string): string | null {
    if (!navigated && currentDraft !== undefined) draft = currentDraft;
    if (entries.length === 0) return null;
    if (navigated && cursor > 0) cursor -= 1;
    else cursor = entries.length - 1;
    navigated = true;
    return entries[cursor] ?? null;
  }

  function next(): string | null {
    if (!navigated) return null;
    if (cursor >= entries.length - 1) {
      cursor = entries.length;
      draft = null;
      navigated = false;
      return null;
    }
    cursor += 1;
    return entries[cursor] ?? null;
  }

  return {
    get size() {
      return entries.length;
    },
    push,
    previous,
    next,
    entries: () => [...entries],
    currentDraft: () => draft,
  };
}

interface PromptHistoryEntry {
  readonly text: string;
  readonly shell: boolean;
}

export interface PromptHistory {
  readonly size: number;
  push(text: string, shell?: boolean): void;
  previous(draft?: PromptHistoryEntry): PromptHistoryEntry | null;
  next(): PromptHistoryEntry | null;
  entries(): readonly PromptHistoryEntry[];
  currentDraft(): PromptHistoryEntry | null;
}

/** 带模式的输入历史：上翻/下翻同时恢复 shell 或普通模式，草稿被暂存。 */
export function createPromptHistory(limit = 100): PromptHistory {
  const entries: PromptHistoryEntry[] = [];
  let cursor = -1;
  let draft: PromptHistoryEntry | null = null;
  let navigated = false;

  function push(text: string, shell = false): void {
    const last = entries.at(-1);
    if (last !== undefined && last.text === text && last.shell === shell) {
      cursor = entries.length - 1;
      draft = null;
      navigated = false;
      return;
    }
    entries.push({ text, shell });
    while (entries.length > limit) entries.shift();
    cursor = entries.length - 1;
    draft = null;
    navigated = false;
  }

  function previous(currentDraft?: PromptHistoryEntry): PromptHistoryEntry | null {
    if (!navigated && currentDraft !== undefined) draft = currentDraft;
    if (entries.length === 0) return null;
    if (navigated) {
      if (cursor > 0) cursor -= 1;
      else return entries[0] ?? null;
    } else {
      cursor = entries.length - 1;
    }
    navigated = true;
    return entries[cursor] ?? null;
  }

  function next(): PromptHistoryEntry | null {
    if (!navigated) return null;
    if (cursor >= entries.length - 1) {
      const restored = draft;
      cursor = entries.length;
      draft = null;
      navigated = false;
      return restored;
    }
    cursor += 1;
    return entries[cursor] ?? null;
  }

  return {
    get size() {
      return entries.length;
    },
    push,
    previous,
    next,
    entries: () => entries.map((entry) => ({ ...entry })),
    currentDraft: () => (draft === null ? null : { ...draft }),
  };
}

