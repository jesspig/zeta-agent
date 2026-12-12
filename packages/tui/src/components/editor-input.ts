/**
 * 输入区按键分发：leader 序列 → 候选菜单 → Esc/回车 → 清空 → 历史 → 托管编辑键。
 * 全部动作通过注入的依赖落到真实的编辑器控件与状态上，便于逐键测试。
 */
import type { KeyEvent } from "@opentui/core";
import { createInterruptController, createPromptLeader, canQueuePrompt, QUEUE_WARNING, EDITOR_CONTEXT_QUEUE_WARNING, resolveSubmitIntent, shouldArchiveDraft, type InterruptController, type PromptLeader } from "./editor-controls";
import { resolvePromptEditAction, runPromptEditAction, type PromptEditAction } from "./editor-keys";
import type { PromptHistory } from "../editor-history";
import type { FollowUpQueue, SubmitMode, TextAreaLike } from "./editor-state";
import type { CandidateItem } from "../candidates";

interface EditorInputDeps {
  readonly area: () => TextAreaLike | null;
  readonly text: () => string;
  readonly attachments: () => number;
  readonly clearAttachments: () => void;
  readonly editorContext?: () => boolean;
  readonly setAreaText: (next: string) => void;
  readonly insert: (next: string) => void;
  readonly submit: (mode: SubmitMode, overrideText?: string) => void;
  readonly shellMode: () => boolean;
  readonly setShellMode: (value: boolean) => void;
  readonly menuOpen: () => boolean;
  readonly menuItems: () => readonly CandidateItem[];
  readonly selected: () => number;
  readonly setSelected: (update: (index: number) => number) => void;
  readonly closeMenu: () => void;
  readonly applySelected: (submitAfter: boolean) => boolean;
  readonly deleteRecent?: () => void;
  readonly history: PromptHistory;
  readonly followUps: FollowUpQueue;
  readonly status: () => "idle" | "streaming" | "tool";
  readonly notify: (text: string) => void;
  readonly copySelection: (text: string) => void;
  readonly openExternalEditor: () => void;
  readonly openImagePreview: () => void;
  readonly openQueueList: () => void;
  readonly onEscape: () => void;
  readonly onInterrupt: () => void;
  readonly onBackground: () => void;
  readonly onInterruptArmedChange?: (armed: boolean) => void;
}

export interface EditorInput {
  handleKey(key: KeyEvent): void;
  readonly interrupt: InterruptController;
  readonly leader: PromptLeader;
}

export function createEditorInput(deps: EditorInputDeps): EditorInput {
  const interrupt = createInterruptController();
  const leader = createPromptLeader({
    commands: [
      { name: "prompt.queue", key: { name: "return" } },
      { name: "prompt.editor", key: { name: "e" } },
      { name: "prompt.images", key: { name: "i" } },
      { name: "queue.list", key: { name: "q" } },
    ],
  });

  const currentText = (): string => deps.area()?.plainText ?? deps.text();
  const consume = (key: KeyEvent): void => {
    key.preventDefault();
    key.stopPropagation();
  };
  const runEdit = (action: PromptEditAction): boolean => {
    const area = deps.area();
    if (area === null) return false;
    const before = area.plainText;
    const handled = runPromptEditAction(area, action);
    // 行尾时 "删除到行尾" 退化为删除整行，保证与 kill-line 一致的可观察效果。
    if (action === "delete-to-line-end" && area.plainText === before) {
      area.deleteLine?.();
      return area.plainText !== before;
    }
    return handled;
  };

  const queuePrompt = (): void => {
    const value = currentText();
    const decision = canQueuePrompt(value, {
      shell: deps.shellMode(),
      editorContext: deps.editorContext?.() ?? false,
    });
    if (!decision.ok) {
      if (decision.reason === "editor-context") deps.notify(EDITOR_CONTEXT_QUEUE_WARNING);
      else if (decision.reason !== "empty") deps.notify(QUEUE_WARNING);
      return;
    }
    deps.submit("follow-up");
  };

  const submitPrompt = (): void => {
    const value = currentText().trim();
    if (value.length === 0) {
      const next = deps.followUps.take();
      if (next !== undefined) {
        deps.setAreaText("");
        deps.submit("steer", next);
      }
      return;
    }
    deps.submit("steer");
  };

  const handleKey = (key: KeyEvent): void => {
    if (key.eventType === "release" || (key as { isComposing?: boolean }).isComposing === true) return;

    const fed = leader.feed(key);
    if (fed.kind === "pending") { consume(key); return; }
    if (fed.kind === "consumed") { consume(key); return; }
    if (fed.kind === "command") {
      consume(key);
      if (fed.command === "prompt.queue") queuePrompt();
      else if (fed.command === "prompt.editor") deps.openExternalEditor();
      else if (fed.command === "prompt.images") deps.openImagePreview();
      else if (fed.command === "queue.list") deps.openQueueList();
      return;
    }

    if (deps.menuOpen()) {
      if (key.ctrl === true && key.name.toLowerCase() === "d" && deps.menuItems().length > 0) {
        consume(key);
        deps.deleteRecent?.();
        return;
      }
      if (key.name === "up" || (key.ctrl === true && key.name.toLowerCase() === "p")) {
        consume(key);
        deps.setSelected((index) => {
          const size = deps.menuItems().length;
          return size === 0 ? 0 : (index - 1 + size) % size;
        });
        return;
      }
      if (key.name === "down" || (key.ctrl === true && key.name.toLowerCase() === "n")) {
        consume(key);
        deps.setSelected((index) => {
          const size = deps.menuItems().length;
          return size === 0 ? 0 : (index + 1) % size;
        });
        return;
      }
      if (key.name === "tab") {
        consume(key);
        deps.applySelected(false);
        return;
      }
      if ((key.name === "return" || key.name === "enter") && key.shift !== true) {
        consume(key);
        if (deps.applySelected(true)) return;
      }
      if (key.name === "escape") {
        consume(key);
        deps.closeMenu();
        return;
      }
    }

    if (key.name === "escape") {
      consume(key);
      if (deps.shellMode()) {
        deps.setShellMode(false);
        interrupt.disarm();
        deps.onInterruptArmedChange?.(false);
        return;
      }
      if (deps.status() !== "idle") {
        if (interrupt.press() === "interrupted") {
          deps.onInterruptArmedChange?.(false);
          deps.onInterrupt();
        } else {
          deps.onInterruptArmedChange?.(true);
        }
        return;
      }
      interrupt.disarm();
      deps.onInterruptArmedChange?.(false);
      deps.onEscape();
      return;
    }

    const intent = resolveSubmitIntent(key);
    if (intent !== null) {
      if (intent === "newline") {
        consume(key);
        deps.area()?.newLine?.();
        return;
      }
      consume(key);
      if (intent === "queue") queuePrompt();
      else submitPrompt();
      return;
    }

    if (key.ctrl === true && key.shift !== true && key.name.toLowerCase() === "c") {
      const value = currentText();
      if (value.length > 0 || deps.attachments() > 0) {
        consume(key);
        if (shouldArchiveDraft(value, deps.attachments())) deps.history.push(value, deps.shellMode());
        deps.clearAttachments();
        deps.setAreaText("");
        return;
      }
      if (deps.shellMode()) {
        consume(key);
        deps.setShellMode(false);
        return;
      }
      return;
    }

    if (key.name === "up" && (key.meta === true || key.option === true)) {
      consume(key);
      if (deps.shellMode()) return;
      const next = deps.followUps.take();
      if (next !== undefined) deps.setAreaText(next);
      return;
    }

    if (key.name === "up" || key.name === "down") {
      const area = deps.area();
      const value = currentText();
      const rows = value.split("\n").length;
      const row = area?.logicalCursor.row ?? 0;
      if (key.name === "up" && row === 0) {
        const previous = deps.history.previous({ text: value, shell: deps.shellMode() });
        if (previous !== null) {
          consume(key);
          deps.setAreaText(previous.text);
          deps.setShellMode(previous.shell);
          return;
        }
      }
      if (key.name === "down" && row >= rows - 1) {
        const next = deps.history.next();
        if (next !== null) {
          consume(key);
          deps.setAreaText(next.text);
          deps.setShellMode(next.shell);
          return;
        }
      }
      if (runEdit(key.name === "up" ? "move-up" : "move-down")) { consume(key); return; }
      return;
    }

    if (key.ctrl === true && key.shift === true && key.name.toLowerCase() === "c") {
      consume(key);
      const selected = currentText();
      if (selected.length > 0) deps.copySelection(selected);
      return;
    }

    if (key.ctrl === true && key.name === "b" && deps.status() !== "idle") {
      consume(key);
      deps.onBackground();
      return;
    }

    const action = resolvePromptEditAction(key);
    if (action !== null) {
      // 只阻止控件默认行为，不截断其他全局处理器（例如查找占用 ctrl+f）。
      key.preventDefault();
      runEdit(action);
    }
  };

  return { handleKey, interrupt, leader };
}