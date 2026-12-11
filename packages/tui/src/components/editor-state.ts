import type { KeyEvent } from "@opentui/core";
import { createSignal } from "solid-js";
import { createHistory } from "../editor-history";
import { foldBracketedPaste, graphemeSafeTruncate, killRing, undoStack } from "../paste";

export interface EditorHandle {
  value(): string;
  setValue(value: string): void;
  onKey(key: KeyEvent): boolean;
  addImageAttachment?(mimeType: string, bytes: Uint8Array): void;
  snapshotAttachments?(): readonly import("../attachments").ImageAttachment[];
  restoreAttachments?(attachments: readonly import("../attachments").ImageAttachment[]): void;
  queueEntries?(): readonly string[];
  takeQueuedAt?(index: number): string | undefined;
  dropQueuedAt?(index: number): boolean;
}

export type SubmitMode = "steer" | "follow-up";

export function resolveSubmitMode(
  key: Pick<KeyEvent, "name"> & Partial<Pick<KeyEvent, "meta" | "option" | "shift">>,
): SubmitMode | null {
  if (key.name !== "return" && key.name !== "enter") return null;
  if (key.shift) return null;
  return key.meta || key.option ? "follow-up" : "steer";
}

export interface FollowUpEntry {
  readonly id: number;
  readonly text: string;
}

export function enqueueFollowUp(text: string, id: number): FollowUpEntry {
  return { id, text };
}

export interface FollowUpQueue {
  enqueue(text: string): void;
  take(): string | undefined;
  removeAt(index: number): string | undefined;
  size(): number;
  entries(): readonly string[];
}

export function createFollowUpQueue(): FollowUpQueue {
  const items: string[] = [];
  return {
    enqueue(text) { items.push(text); },
    take() { return items.shift(); },
    removeAt(index) {
      if (index < 0 || index >= items.length) return undefined;
      return items.splice(index, 1)[0];
    },
    size() { return items.length; },
    entries() { return [...items]; },
  };
}

export function drainQueue(queue: FollowUpQueue): string[] {
  const drained: string[] = [];
  for (;;) {
    const next = queue.take();
    if (next === undefined) break;
    drained.push(next);
  }
  return drained;
}

export function createEditorState(existingFollowUps?: FollowUpQueue) {
  const history = createHistory(100);
  const ring = killRing();
  const undo = undoStack();
  const followUps = existingFollowUps ?? createFollowUpQueue();
  const [value, setValue] = createSignal("");
  const [pasted, setPasted] = createSignal(0);

  function commit(next: string): void {
    setValue(next);
    undo.record(next);
  }

  function handlePaste(raw: string): void {
    const folded = foldBracketedPaste(raw);
    setPasted((count) => count + folded.blocks.length);
    commit(value() + folded.text);
  }

  function handleKey(key: KeyEvent): boolean {
    if (key.name === "up" && (key.meta || key.option)) {
      const next = followUps.take();
      if (next !== undefined) {
        commit(value().length > 0 ? `${value()} ${next}` : next);
        return true;
      }
    }
    if (key.name === "up") {
      const previous = history.previous(value());
      if (previous !== null) commit(previous);
      return true;
    }
    if (key.name === "down") {
      const next = history.next();
      if (next !== null) commit(next);
      return true;
    }
    if ((key.ctrl || key.meta) && key.name === "k") {
      ring.kill(value());
      commit("");
      return true;
    }
    if ((key.ctrl || key.meta) && key.name === "y") {
      const yanked = ring.yankPop();
      if (yanked !== null) commit(value() + yanked);
      return true;
    }
    if ((key.ctrl || key.meta) && key.name === "z") {
      const previous = undo.undo();
      if (previous !== null) setValue(previous);
      return true;
    }
    return false;
  }

  function submit(): string {
    const text = value().trim();
    if (text.length > 0) history.push(text);
    commit("");
    return text;
  }

  function submitWithMode(mode: SubmitMode): string {
    const text = value().trim();
    if (text.length === 0) return "";
    if (mode === "follow-up") {
      followUps.enqueue(text);
      commit("");
      return "";
    }
    return submit();
  }

  function abort(): string {
    const drained = drainQueue(followUps);
    if (drained.length === 0) return value();
    const restored = [...drained, value()].filter((part) => part.length > 0).join("\n");
    commit(restored);
    return restored;
  }

  return {
    value, setValue, commit, handleKey, handlePaste, submit, submitWithMode, abort,
    followUps, pasted, graphemeSafeTruncate, history,
  };
}
