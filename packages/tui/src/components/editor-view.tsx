import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import type { KeyEvent } from "@opentui/core";
import { useOsc } from "../osc-context";
import { createPasteRegistry, createSerialQueue } from "../paste";
import type { SlashCommand } from "../slash";
import type { FileSearchFn, MentionSources } from "../candidates";
import { useTheme } from "../theme-context";
import { EditorBorder } from "./editor-border";
import { EditorAttachmentPreview } from "./editor-attachment-preview";
import { createEditorState, createFollowUpQueue, type FollowUpQueue } from "./editor-state";
import { CandidateMenu } from "./editor-candidate-menu";
import { currentPlaceholderText, metaRightLabel, metaRowVisible, placeholderPoolOf } from "./editor-meta";
import { createEditorInput, type EditorInput } from "./editor-input";
import { createEditorCompletion } from "./editor-completion";
import { searchDirectories } from "./editor-directories";
import { createManagedInput, type ManagedInput } from "../keymap-focus";
import { createPromptHistory } from "../editor-history";
import { isExitWord } from "./editor-controls";
import { createEditorContextStore, formatSelectionContext, type EditorContextStore } from "./editor-context";
import { resolveExternalEditorCommand, runExternalEditor } from "./editor-external";
import type { EditorHandle, SubmitMode, TextAreaLike } from "./editor-state";
import {
  IMAGE_CHIP,
  buildPromptParts,
  classifyPaste,
  createAttachmentBudget,
  expandAttachmentReferences,
  makeImageAttachment,
  type ImageAttachment,
  type PromptPart,
} from "../attachments";

export type { PromptPart } from "../attachments";
export type { EditorHandle, SubmitMode, FollowUpEntry, FollowUpQueue } from "./editor-state";
export { resolveSubmitMode, enqueueFollowUp, createFollowUpQueue, drainQueue, createEditorState } from "./editor-state";

export interface ShellRunResult {
  readonly ok: boolean;
  readonly output: string;
}

export type ShellCommandFn = (command: string) => Promise<ShellRunResult> | ShellRunResult;

interface ZetaEditorProps {
  readonly onSubmit?: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onSubmitWithMode?: (text: string, mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onSubmitError?: (error: unknown) => void;
  readonly onNotify?: (text: string) => void;
  readonly onExit?: () => void;
  readonly onInterrupt?: () => void;
  /** 候选菜单开关变化；运行时据此让出全局键位。 */
  readonly onCompletionStateChange?: (open: boolean) => void;
  readonly onBackground?: () => void;
  readonly onOpenQueue?: () => void;
  readonly onExternalEditor?: (text: string) => Promise<string | null> | string | null;
  readonly readClipboardText?: () => Promise<string | null> | string | null;
  readonly selectionContext?: import("./editor-context").EditorSelectionContext | null;
  readonly placeholder?: string;
  readonly placeholders?: readonly string[];
  readonly metaLabel?: string;
  readonly commands?: readonly SlashCommand[];
  readonly fileSearch?: FileSearchFn;
  readonly mentionSources?: MentionSources;
  readonly directorySearch?: (query: string) => Promise<readonly string[]> | readonly string[];
  readonly recentDirectories?: readonly string[];
  readonly onRemoveRecentDirectory?: (path: string) => void;
  readonly cwd?: string;
  readonly separator?: string;
  readonly onShellCommand?: ShellCommandFn;
  readonly onShellResult?: (command: string, result: ShellRunResult) => void;
  readonly onSubmitParts?: (parts: readonly PromptPart[], mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onAttachmentDegraded?: (count: number) => void;
  readonly status?: "idle" | "streaming" | "tool";
  readonly onChange?: (text: string) => void;
  readonly onEscape?: () => void;
  readonly onHandle?: (handle: EditorHandle) => void;
  readonly followUps?: FollowUpQueue;
  /** 覆盖层打开时暂停自定义按键处理，把关闭键让给对话框。 */
  readonly suspended?: boolean;
  /** 由运行时键位内核提供的托管输入状态；缺省时编辑器自建一份。 */
  readonly managedInput?: ManagedInput;
}

export function ZetaEditor(props: ZetaEditorProps) {
  const theme = useTheme();
  const osc = useOsc();
  const dimensions = useTerminalDimensions();
  const width = createMemo(() => Math.max(20, dimensions().width));
  const editorState = createEditorState(props.followUps);
  const history = createPromptHistory(100);
  const managed = props.managedInput ?? createManagedInput();
  const pasteRegistry = createPasteRegistry();
  const serializePaste = createSerialQueue();
  const budget = createAttachmentBudget();
  let area: TextAreaLike | null = null;
  let submitting = false;
  const [text, setText] = createSignal("");
  const [placeholderIndex, setPlaceholderIndex] = createSignal(0);
  const [recentDirectories, setRecentDirectories] = createSignal<readonly string[]>(props.recentDirectories ?? []);
  const [queuedCount, setQueuedCount] = createSignal(editorState.followUps.size());
  const [shellMode, setShellMode] = createSignal(false);
  const [attachments, setAttachments] = createSignal<readonly ImageAttachment[]>([]);
  const [previewOpen, setPreviewOpen] = createSignal(false);
  const [previewIndex, setPreviewIndex] = createSignal(0);
  const [contextVersion, setContextVersion] = createSignal(0);
  const [interruptArmed, setInterruptArmed] = createSignal(false);
  const contextStore: EditorContextStore = createEditorContextStore();
  createEffect(() => {
    contextStore.accept(props.selectionContext ?? null);
    setContextVersion((value) => value + 1);
  });
  const selectionText = () => {
    contextVersion();
    return formatSelectionContext(contextStore.current());
  };
  const notify = (message: string): void => {
    if (props.onNotify !== undefined) props.onNotify(message);
    else props.onSubmitError?.(new Error(message));
  };
  const addImageAttachment = (mimeType: string, bytes: Uint8Array): boolean => {
    const limit = budget.add(bytes.length);
    if (!limit.ok) {
      props.onSubmitError?.(new Error(`附件超过上限（${Math.round(limit.limit / 1024 / 1024)}MB），未附加`));
      return false;
    }
    setAttachments([...attachments(), makeImageAttachment(mimeType, bytes, attachments().length)]);
    insert(IMAGE_CHIP);
    return true;
  };
  const clearAttachments = (): void => {
    setAttachments([]);
    budget.reset();
  };
  const refreshQueuedCount = () => setQueuedCount(editorState.followUps.size());
  const placeholderPool = () => placeholderPoolOf(props.placeholders, props.placeholder);
  const currentPlaceholder = () => currentPlaceholderText(shellMode(), placeholderPool(), placeholderIndex());
  const metaVisible = () =>
    metaRowVisible(dimensions().height, props.metaLabel, queuedCount(), attachments().length) ||
    selectionText().length > 0;
  const metaRightText = () =>
    [props.metaLabel, metaRightLabel(queuedCount(), attachments().length, props.status, interruptArmed())]
      .filter((part) => part !== undefined && part.length > 0)
      .join(" · ");

  const commands = createMemo<readonly SlashCommand[]>(() => props.commands ?? []);
  const completion = createEditorCompletion({
    commands,
    fileSearch: props.fileSearch,
    mentionSources: () => props.mentionSources ?? {},
    directorySearch: (query) => props.directorySearch?.(query) ?? searchDirectories(props.cwd ?? process.cwd(), query),
    recentDirectories: () => recentDirectories(),
    removeRecentDirectory: (path) => {
      setRecentDirectories((current) => current.filter((entry) => entry !== path));
      props.onRemoveRecentDirectory?.(path);
    },
    separator: props.separator,
  });
  const menuOpen = () => completion.state().open;
  createEffect(() => props.onCompletionStateChange?.(menuOpen()));
  const menuItems = () => completion.state().items;
  const selected = () => completion.state().selected;
  const rememberDirectory = (path: string): void => {
    setRecentDirectories((current) => [path, ...current.filter((entry) => entry !== path)].slice(0, 10));
  };

  const syncText = (next: string): void => {
    setText(next);
    props.onChange?.(next);
    if (!shellMode() && next === "!") {
      setShellMode(true);
      setAreaText("");
      return;
    }
    if (shellMode()) { completion.close(); return; }
    completion.update(next);
  };

  const setAreaText = (next: string): void => {
    if (area !== null) {
      area.setText(next);
      area.gotoBufferEnd?.();
      area.focus();
    }
    syncText(next);
  };

  const insert = (next: string): void => {
    if (area !== null) {
      area.insertText(next);
      area.focus();
      syncText(area.plainText);
    } else {
      setAreaText(next);
    }
  };

  const submitWithMode = async (mode: SubmitMode, overrideText?: string): Promise<void> => {
    if (submitting) return;
    const currentText = area?.plainText ?? text();
    let value = (overrideText ?? currentText).trim();
    if (value.length === 0) return;
    if (isExitWord(value)) {
      setAreaText("");
      props.onExit?.();
      return;
    }
    const degraded = attachments().length > 0 && props.onSubmitParts === undefined;
    if (degraded) value = expandAttachmentReferences(value, attachments());
    const finishAccepted = () => {
      history.push(value, shellMode());
      clearAttachments();
      editorState.setValue(value);
      editorState.submitWithMode(mode);
      refreshQueuedCount();
      setPlaceholderIndex((index) => (index + 1) % Math.max(1, placeholderPool().length));
      if ((area?.plainText ?? text()) === currentText) setAreaText("");
    };
    let shellCommand = shellMode() ? value : value.startsWith("!") ? value.slice(1).trim() : null;
    if (shellCommand !== null && shellCommand.length > 0) {
      if (attachments().length > 0 && props.onSubmitParts !== undefined) {
        shellCommand = expandAttachmentReferences(shellCommand, attachments());
      }
      if (props.onShellCommand === undefined) {
        props.onSubmitError?.(new Error("Shell 命令未接线"));
        return;
      }
      setShellMode(true);
      submitting = true;
      try {
        const result = await props.onShellCommand(shellCommand);
        props.onShellResult?.(shellCommand, result);
        if ((area?.plainText ?? text()) === currentText) setAreaText("");
        setShellMode(false);
      } catch (error) {
        props.onSubmitError?.(error);
      } finally {
        submitting = false;
      }
      return;
    }
    if (attachments().length > 0 && props.onSubmitParts !== undefined) {
      submitting = true;
      try {
        const accepted = await props.onSubmitParts(buildPromptParts(currentText.trim(), attachments()), mode);
        if (accepted === false) return;
        finishAccepted();
      } catch (error) {
        props.onSubmitError?.(error);
      } finally {
        submitting = false;
      }
      return;
    }
    if (degraded) props.onAttachmentDegraded?.(attachments().length);
    const handler = props.onSubmitWithMode ?? props.onSubmit;
    if (handler === undefined) return;
    submitting = true;
    try {
      const accepted = await handler(value, mode);
      if (accepted === false) return;
      finishAccepted();
    } catch (error) {
      props.onSubmitError?.(error);
    } finally {
      submitting = false;
    }
  };

  const applySelected = (submitAfter: boolean): boolean => {
    const item = menuItems()[selected()];
    const result = completion.apply(text(), submitAfter);
    if (!result.handled) return false;
    if (result.submitText !== undefined) {
      void submitWithMode("steer", result.submitText);
    } else {
      setAreaText(result.text);
      if (item !== undefined && item.kind === "directory" && (result.keepOpen === true || submitAfter)) {
        rememberDirectory(item.id.slice(1));
      }
    }
    if (result.keepOpen !== true) completion.close();
    return true;
  };

  const openExternalEditor = (): void => {
    const current = area?.plainText ?? text();
    if (props.onExternalEditor !== undefined) {
      void Promise.resolve(props.onExternalEditor(current))
        .then((next) => { if (next !== null && next !== undefined) setAreaText(next); })
        .catch((error: unknown) => props.onSubmitError?.(error));
      return;
    }
    const command = resolveExternalEditorCommand({ VISUAL: process.env.VISUAL, EDITOR: process.env.EDITOR });
    void runExternalEditor({ text: current, command })
      .then((result) => {
        if (result.ok && result.text !== undefined) setAreaText(result.text);
        else notify(`打开编辑器失败：${result.reason ?? "未知原因"}`);
      })
      .catch((error: unknown) => props.onSubmitError?.(error));
  };

  const input: EditorInput = createEditorInput({
    area: () => area,
    text,
    attachments: () => attachments().length,
    clearAttachments,
    editorContext: () => selectionText().length > 0,
    setAreaText,
    insert,
    submit: (mode, overrideText) => { void submitWithMode(mode, overrideText); },
    shellMode,
    setShellMode,
    menuOpen,
    menuItems,
    selected,
    setSelected: (update) => completion.select(update(selected())),
    closeMenu: () => completion.close(),
    applySelected,
    deleteRecent: () => { completion.deleteSelected(); },
    history,
    followUps: editorState.followUps,
    status: () => props.status ?? "idle",
    notify,
    copySelection: (value) => osc.copySelection(pasteRegistry.expandPlaceholders(value)),
    openExternalEditor,
    openImagePreview: () => setPreviewOpen((open) => !open),
    openQueueList: () => { props.onOpenQueue?.(); },
    onEscape: () => {
      editorState.setValue(area?.plainText ?? text());
      const restored = editorState.abort();
      refreshQueuedCount();
      if (restored !== (area?.plainText ?? text())) setAreaText(restored);
      props.onEscape?.();
    },
    onInterrupt: () => {
      setInterruptArmed(false);
      if (props.onInterrupt !== undefined) props.onInterrupt();
      else props.onEscape?.();
    },
    onBackground: () => {
      if (props.onBackground !== undefined) props.onBackground();
      else notify("当前宿主不支持后台化");
    },
    onInterruptArmedChange: (armed) => setInterruptArmed(armed),
  });

  props.onHandle?.({
    value: () => area?.plainText ?? text(),
    setValue: (value) => setAreaText(value),
    focus: () => area?.focus(),
    blur: () => area?.blur?.(),
    onKey: () => false,
    addImageAttachment,
    snapshotAttachments: () => attachments(),
    restoreAttachments: (atts) => setAttachments([...atts]),
    queueEntries: () => editorState.followUps.entries(),
    takeQueuedAt: (index) => { const taken = editorState.followUps.removeAt(index); refreshQueuedCount(); return taken; },
    dropQueuedAt: (index) => { const taken = editorState.followUps.removeAt(index); refreshQueuedCount(); return taken !== undefined; },
    isShellMode: () => shellMode(),
    setShellMode: (value) => setShellMode(value),
    expandPaste: (id) => pasteRegistry.expand(id),
    openExternalEditor,
    selectionContext: () => props.selectionContext ?? null,
    clearSelectionContext: () => {
      contextStore.clear();
      setContextVersion((value) => value + 1);
    },
  });
  onMount(() => {
    managed.setFocus("multiline");
    area?.focus();
  });
  onCleanup(() => managed.setFocus("none"));

  useKeyboard((key: KeyEvent) => {
    if (props.suspended === true) return;
    if (!managed.isManaged()) return;
    input.handleKey(key);
  });

  const decoder = new TextDecoder();
  usePaste((event) => {
    const classified = classifyPaste(event.metadata);
    if (classified.kind === "image") {
      event.preventDefault();
      addImageAttachment(classified.mimeType ?? "image/png", event.bytes);
      return;
    }
    const raw = decoder.decode(event.bytes);
    event.preventDefault();
    void serializePaste(async () => {
      if (raw.length === 0) {
        const clipboard = props.readClipboardText === undefined ? null : await props.readClipboardText();
        if (clipboard !== null && clipboard.length > 0) insert(pasteRegistry.insert(clipboard, area?.plainText ?? text()).text);
        return;
      }
      const folded = pasteRegistry.insert(raw, area?.plainText ?? text());
      if (folded.kind === "expanded" && folded.blockId !== undefined) {
        const placeholder = `[paste #${folded.blockId}]`;
        const current = area?.plainText ?? text();
        setAreaText(current.endsWith(placeholder) ? current.slice(0, -placeholder.length) + folded.text : current + folded.text);
        return;
      }
      insert(folded.text);
    });
  });

  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        flexDirection="column"
        border={true}
        borderStyle="rounded"
        borderColor={theme.color(shellMode() || (props.status ?? "idle") !== "idle" ? "borderAccent" : "borderMuted")}
        paddingLeft={1}
        paddingRight={1}
      >
      <EditorBorder status={props.status ?? "idle"} shell={shellMode()} />
      <Show when={attachments().length > 0}>
        <EditorAttachmentPreview
          attachments={attachments()}
          expanded={previewOpen()}
          selected={previewIndex()}
          onSelect={(index) => {
            setPreviewIndex(index);
            setPreviewOpen(true);
          }}
        />
      </Show>
      <box>
        <textarea
          ref={(element) => {
            area = element as unknown as TextAreaLike;
          }}
          focused={true}
          width="100%"
          placeholder={currentPlaceholder()}
          textColor={theme.color("text")}
          placeholderColor={theme.color("dim")}
          cursorColor={theme.color("accent")}
          backgroundColor="transparent"
          focusedBackgroundColor="transparent"
          keyBindings={[
            { name: "return", shift: true, action: "newline" },
            { name: "return", action: "submit" },
          ]}
          onSubmit={() => {}}
          onContentChange={() => {
            syncText(area?.plainText ?? "");
          }}
        />
      </box>
      <Show when={metaVisible()}>
        <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
          <text fg={theme.color("muted")}>{selectionText()}</text>
          <text fg={theme.color(interruptArmed() ? "error" : "muted")}>{metaRightText()}</text>
        </box>
      </Show>
      </box>
      <Show when={menuOpen()}>
        <CandidateMenu
          items={menuItems()}
          selected={selected()}
          width={width()}
          emptyText={completion.state().emptyText}
          confirmDelete={completion.state().confirmDelete}
        />
      </Show>
    </box>
  );
}
