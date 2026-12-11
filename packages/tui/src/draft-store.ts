import { createEffect, on } from "solid-js";
import type { ImageAttachment } from "./attachments";
import type { EditorHandle } from "./components/editor-state";

export interface DraftSnapshot {
  readonly text: string;
  readonly attachments: readonly ImageAttachment[];
}

export interface DraftStore {
  save(key: string, snapshot: DraftSnapshot): void;
  load(key: string): DraftSnapshot | undefined;
  stash(snapshot: DraftSnapshot): void;
  stashPop(): DraftSnapshot | undefined;
  stashList(): readonly DraftSnapshot[];
  stashRemoveAt(index: number): DraftSnapshot | undefined;
  stashCount(): number;
}

function clone(snapshot: DraftSnapshot): DraftSnapshot {
  return { text: snapshot.text, attachments: [...snapshot.attachments] };
}

export function createDraftStore(): DraftStore {
  const drafts = new Map<string, DraftSnapshot>();
  const stashStack: DraftSnapshot[] = [];
  return {
    save(key, snapshot) {
      if (snapshot.text.length === 0 && snapshot.attachments.length === 0) drafts.delete(key);
      else drafts.set(key, clone(snapshot));
    },
    load: (key) => {
      const found = drafts.get(key);
      return found === undefined ? undefined : clone(found);
    },
    stash: (snapshot) => {
      stashStack.push(clone(snapshot));
    },
    stashPop: () => {
      const popped = stashStack.pop();
      return popped === undefined ? undefined : clone(popped);
    },
    stashList: () => stashStack.map(clone),
    stashRemoveAt: (index) => {
      if (index < 0 || index >= stashStack.length) return undefined;
      const [removed] = stashStack.splice(index, 1);
      return removed === undefined ? undefined : clone(removed);
    },
    stashCount: () => stashStack.length,
  };
}

export interface DraftControllerDeps {
  readonly draftKey: () => string;
  readonly editorText: () => string;
  readonly editorHandle: () => EditorHandle | undefined;
  readonly editorMountSeq: () => number;
  readonly pendingRestore: () => DraftSnapshot | undefined;
  readonly setPendingRestore: (snapshot: DraftSnapshot | undefined) => void;
  readonly notify: (text: string) => void;
  readonly openSelector: (kind: "stash" | "queue") => void;
}

export interface DialogOptionLite {
  readonly value: string;
  readonly label: string;
}

export function createDraftController(deps: DraftControllerDeps) {
  const store = createDraftStore();
  const currentSnapshot = (): DraftSnapshot => ({
    text: deps.editorText(),
    attachments: deps.editorHandle()?.snapshotAttachments?.() ?? [],
  });
  const restoreSnapshot = (snap: DraftSnapshot, append: boolean) => {
    const h = deps.editorHandle();
    if (h === undefined) return;
    const merged = append ? [...(h.snapshotAttachments?.() ?? []), ...snap.attachments] : [...snap.attachments];
    const cur = deps.editorText();
    h.setValue(append && cur.length > 0 ? `${cur}\n${snap.text}` : snap.text);
    h.restoreAttachments?.(merged);
  };
  createEffect(on(deps.draftKey, (key, prev) => {
    if (prev === undefined) return;
    const h = deps.editorHandle();
    if (h === undefined) return;
    const snap = store.load(key);
    h.setValue(snap?.text ?? "");
    h.restoreAttachments?.(snap?.attachments ?? []);
  }));
  createEffect(() => {
    const text = deps.editorText();
    store.save(deps.draftKey(), { text, attachments: deps.editorHandle()?.snapshotAttachments?.() ?? [] });
  });
  const queuePendingRestore = (text: string, atts: readonly ImageAttachment[]) => {
    const cur = deps.editorText();
    deps.setPendingRestore({ text: cur.length > 0 ? `${cur}\n${text}` : text, attachments: atts });
  };
  return {
    store,
    stashCurrent() {
      const snap = currentSnapshot();
      if (snap.text.length === 0 && snap.attachments.length === 0) {
        deps.notify("没有可暂存的草稿");
        return;
      }
      store.stash(snap);
      deps.editorHandle()?.setValue("");
      deps.editorHandle()?.restoreAttachments?.([]);
      deps.notify(`已暂存 ${store.stashCount()} 条草稿`);
    },
    popStash() {
      const popped = store.stashPop();
      if (popped === undefined) deps.notify("暂存为空");
      else restoreSnapshot(popped, true);
    },
    openStashList() {
      if (store.stashCount() === 0) deps.notify("暂存为空");
      else deps.openSelector("stash");
    },
    openQueue() {
      const entries = deps.editorHandle()?.queueEntries?.() ?? [];
      if (entries.length === 0) deps.notify("队列为空");
      else deps.openSelector("queue");
    },
    dropFirstQueued() {
      const dropped = deps.editorHandle()?.dropQueuedAt?.(0) ?? false;
      const remaining = deps.editorHandle()?.queueEntries?.()?.length ?? 0;
      deps.notify(dropped ? `已撤销一条排队，剩余 ${remaining} 条` : "队列为空");
    },
    stashOptions(): readonly DialogOptionLite[] {
      return store.stashList().map((s, i) => ({
        value: String(i),
        label: s.text.length > 0 ? s.text.slice(0, 40) : "[图片附件]",
      }));
    },
    queueOptions(): readonly DialogOptionLite[] {
      return (deps.editorHandle()?.queueEntries?.() ?? []).map((t, i) => ({
        value: String(i),
        label: t.slice(0, 40),
      }));
    },
    handleDialogSelect(kind: "stash" | "queue", value: string) {
      if (kind === "stash") {
        const snap = store.stashRemoveAt(Number(value));
        if (snap !== undefined) {
          queuePendingRestore(snap.text, [
            ...(deps.editorHandle()?.snapshotAttachments?.() ?? []),
            ...snap.attachments,
          ]);
        }
        return;
      }
      const taken = deps.editorHandle()?.takeQueuedAt?.(Number(value));
      if (taken !== undefined) queuePendingRestore(taken, deps.editorHandle()?.snapshotAttachments?.() ?? []);
    },
  };
}
