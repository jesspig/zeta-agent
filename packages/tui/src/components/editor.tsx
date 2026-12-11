import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import { useOsc } from "../osc-context";
import { foldBracketedPaste, graphemeSafeTruncate, killRing, undoStack } from "../paste";
import { filterSlashCommands, slashQuery, type SlashCommand } from "../slash";
import {
  applyMentionCandidate,
  createMentionSearcher,
  findMentionTrigger,
  toCommandCandidate,
  toFileCandidate,
  type CandidateItem,
  type FileCandidate,
  type FileSearchFn,
} from "../candidates";
import { useTheme } from "../theme-context";
import { EditorBorder } from "./editor-border";
import { createEditorState, resolveSubmitMode, type FollowUpQueue } from "./editor-state";
import { CandidateMenu } from "./candidate-menu";
import { currentPlaceholderText, metaRightLabel, metaRowVisible, placeholderPoolOf } from "./editor-meta";
import type { EditorHandle, SubmitMode } from "./editor-state";
import {
  IMAGE_CHIP,
  MAX_IMAGE_BYTES,
  buildPromptParts,
  classifyPaste,
  expandAttachmentReferences,
  makeImageAttachment,
  type ImageAttachment,
  type PromptPart,
} from "../attachments";

export type { PromptPart } from "../attachments";

export type { EditorHandle, SubmitMode, FollowUpEntry, FollowUpQueue } from "./editor-state";

export interface ShellRunResult {
  readonly ok: boolean;
  readonly output: string;
}

export type ShellCommandFn = (command: string) => Promise<ShellRunResult> | ShellRunResult;
export { resolveSubmitMode, enqueueFollowUp, createFollowUpQueue, drainQueue, createEditorState } from "./editor-state";

interface ZetaEditorProps {
  readonly onSubmit?: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onSubmitWithMode?: (text: string, mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onSubmitError?: (error: unknown) => void;
  readonly placeholder?: string;
  readonly placeholders?: readonly string[];
  readonly metaLabel?: string;
  readonly commands?: readonly SlashCommand[];
  readonly fileSearch?: FileSearchFn;
  readonly onShellCommand?: ShellCommandFn;
  readonly onShellResult?: (command: string, result: ShellRunResult) => void;
  readonly onSubmitParts?: (parts: readonly PromptPart[], mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onAttachmentDegraded?: (count: number) => void;
  readonly status?: "idle" | "streaming" | "tool";
  readonly onChange?: (text: string) => void;
  readonly onEscape?: () => void;
  readonly onHandle?: (handle: EditorHandle) => void;
  readonly followUps?: FollowUpQueue;
}

interface TextAreaLike {
  plainText: string;
  setText(text: string): void;
  insertText(text: string): void;
  focus(): void;
  gotoBufferEnd?(): void;
  logicalCursor: { readonly row: number; readonly col: number };
}
export function ZetaEditor(props: ZetaEditorProps) {
  const theme = useTheme();
  const osc = useOsc();
  const dimensions = useTerminalDimensions();
  const width = createMemo(() => Math.max(20, dimensions().width));
  const editorState = createEditorState(props.followUps);
  const history = editorState.history;
  const ring = killRing();
  const undo = undoStack();
  let area: TextAreaLike | null = null;
  let submitting = false;
  const [text, setText] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [placeholderIndex, setPlaceholderIndex] = createSignal(0);
  const [queuedCount, setQueuedCount] = createSignal(editorState.followUps.size());
  const [shellMode, setShellMode] = createSignal(false);
  const [attachments, setAttachments] = createSignal<readonly ImageAttachment[]>([]);
  const addImageAttachment = (mimeType: string, bytes: Uint8Array) => {
    setAttachments([...attachments(), makeImageAttachment(mimeType, bytes, attachments().length)]); insert(IMAGE_CHIP);
  };
  const refreshQueuedCount = () => setQueuedCount(editorState.followUps.size());
  const placeholderPool = () => placeholderPoolOf(props.placeholders, props.placeholder);
  const currentPlaceholder = () => currentPlaceholderText(shellMode(), placeholderPool(), placeholderIndex());
  const metaVisible = () => metaRowVisible(dimensions().height, props.metaLabel, queuedCount(), attachments().length);
  const metaRightText = () =>
    [props.metaLabel, metaRightLabel(queuedCount(), attachments().length, props.status)]
      .filter((part) => part !== undefined && part.length > 0)
      .join(" · ");

  const commands = createMemo<readonly SlashCommand[]>(() => props.commands ?? []);
  const query = createMemo(() => slashQuery(text()));
  const filtered = createMemo<readonly SlashCommand[]>(() => {
    const current = query();
    if (current === null || commands().length === 0) return [];
    return filterSlashCommands(commands(), current.prefix);
  });

  const [fileResults, setFileResults] = createSignal<readonly FileCandidate[]>([]);
  const mention = createMemo(() => findMentionTrigger(text()));
  const menuItems = createMemo<readonly CandidateItem[]>(() => {
    if (mention() !== null && query() === null) return fileResults().map(toFileCandidate);
    return filtered().map(toCommandCandidate);
  });
  const mentionSearcher = createMentionSearcher(props.fileSearch);
  createEffect(() => {
    const trigger = mention();
    if (trigger === null) { setFileResults([]); return; }
    void mentionSearcher(trigger.query).then((r) => { if (!r.stale) setFileResults(r.items); });
  });

  const syncText = (next: string): void => {
    setText(next);
    props.onChange?.(next);
    if (!shellMode() && next === "!") {
      setShellMode(true);
      setAreaText("");
      return;
    }
    if (!shellMode() && findMentionTrigger(next) !== null && slashQuery(next) === null) {
      setMenuOpen(true);
      setSelected(0);
      return;
    }
    if (shellMode()) { setMenuOpen(false); setSelected(0); return; }
    const current = slashQuery(next);
    if (current === null || commands().length === 0) {
      setMenuOpen(false);
      setSelected(0);
      return;
    }
    const items = filterSlashCommands(commands(), current.prefix);
    setMenuOpen(items.length > 0);
    setSelected(0);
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
    const degraded = attachments().length > 0 && props.onSubmitParts === undefined;
    if (degraded) value = expandAttachmentReferences(value, attachments());
    const finishAccepted = () => {
      setAttachments([]);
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
    if (item === undefined) return false;
    const trigger = mention();
    if (trigger !== null && query() === null) {
      setAreaText(
        applyMentionCandidate(text(), trigger, {
          path: item.id.slice(1),
          kind: item.kind === "directory" ? "directory" : "file",
        }),
      );
    } else if (submitAfter) {
      submitWithMode("steer", item.id);
    } else {
      setAreaText(`${item.id} `);
    }
    setMenuOpen(false);
    return true;
  };

  props.onHandle?.({
    value: () => area?.plainText ?? text(),
    setValue: (value) => setAreaText(value),
    onKey: () => false,
    addImageAttachment,
    snapshotAttachments: () => attachments(),
    restoreAttachments: (atts) => setAttachments([...atts]),
    queueEntries: () => editorState.followUps.entries(),
    takeQueuedAt: (index) => { const taken = editorState.followUps.removeAt(index); refreshQueuedCount(); return taken; },
    dropQueuedAt: (index) => { const taken = editorState.followUps.removeAt(index); refreshQueuedCount(); return taken !== undefined; },
  });
  onMount(() => {
    area?.focus();
  });

  const consume = (key: { preventDefault(): void; stopPropagation(): void }): void => {
    key.preventDefault();
    key.stopPropagation();
  };

  useKeyboard((key) => {
    if (key.eventType === "release") return;

    if (menuOpen()) {
      if (key.name === "up") {
        consume(key);
        setSelected((index) => {
          const size = menuItems().length;
          if (size === 0) return 0;
          return (index - 1 + size) % size;
        });
        return;
      }
      if (key.name === "down") {
        consume(key);
        setSelected((index) => {
          const size = menuItems().length;
          if (size === 0) return 0;
          return (index + 1) % size;
        });
        return;
      }
      if (key.name === "tab") {
        consume(key);
        applySelected(false);
        return;
      }
      if ((key.name === "return" || key.name === "enter") && !key.shift) {
        consume(key);
        if (applySelected(true)) return;
      }
      if (key.name === "escape") {
        consume(key);
        setMenuOpen(false);
        return;
      }
    }

    if (key.name === "escape") {
      consume(key);
      if (shellMode()) {
        setShellMode(false);
        return;
      }
      editorState.setValue(area?.plainText ?? text());
      const restored = editorState.abort();
      refreshQueuedCount();
      if (restored !== (area?.plainText ?? text())) setAreaText(restored);
      props.onEscape?.();
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      const mode = resolveSubmitMode(key);
      if (mode === null) return;
      consume(key);
      submitWithMode(mode);
      return;
    }

    if (shellMode() && key.name === "backspace" && (area?.plainText ?? text()).length === 0) { consume(key); setShellMode(false); return; }

    if (key.name === "up" && (key.meta || key.option)) {
      consume(key);
      if (shellMode()) return;
      editorState.setValue(area?.plainText ?? "");
      if (editorState.handleKey(key)) {
        setAreaText(editorState.value());
        refreshQueuedCount();
      }
      return;
    }

    if (key.name === "up") {
      const row = area?.logicalCursor.row ?? 0;
      if (row === 0 && (area?.plainText.length ?? 0) > 0) {
        const previous = history.previous(area?.plainText ?? "");
        if (previous !== null) {
          consume(key);
          setAreaText(previous);
        }
      }
      return;
    }

    if (key.name === "down") {
      const value = area?.plainText ?? "";
      const rows = value.split("\n").length;
      if ((area?.logicalCursor.row ?? 0) >= rows - 1) {
        const next = history.next();
        if (next !== null) {
          consume(key);
          setAreaText(next);
        }
      }
      return;
    }

    if (key.ctrl && key.shift && key.name.toLowerCase() === "c") {
      consume(key);
      const selected = area?.plainText ?? text();
      if (selected.length > 0) osc.copySelection(selected);
      return;
    }

    if (key.ctrl && key.name === "c") {
      consume(key);
      setAreaText("");
      return;
    }

    if (key.ctrl && key.name === "k") {
      consume(key);
      ring.kill(area?.plainText ?? "");
      setAreaText("");
      return;
    }

    if (key.ctrl && key.name === "y") {
      const yanked = ring.yankPop();
      if (yanked !== null) {
        consume(key);
        insert(yanked);
      }
      return;
    }

    if (key.ctrl && key.name === "z") {
      const previous = undo.undo();
      if (previous !== null) {
        consume(key);
        setAreaText(previous);
      }
    }
  });

  const decoder = new TextDecoder();
  usePaste((event) => {
    const classified = classifyPaste(event.metadata);
    if (classified.kind === "image") {
      event.preventDefault();
      if (event.bytes.length > MAX_IMAGE_BYTES) {
        props.onSubmitError?.(new Error("图片超过 10MB 上限，未附加"));
        return;
      }
      addImageAttachment(classified.mimeType ?? "image/png", event.bytes);
      return;
    }
    const raw = decoder.decode(event.bytes);
    if (raw.length === 0) return;
    const folded = foldBracketedPaste(raw);
    event.preventDefault();
    insert(folded.text);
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
        <box height={1} flexShrink={0} flexDirection="row" justifyContent="flex-end">
          <text fg={theme.color("muted")}>{metaRightText()}</text>
        </box>
      </Show>
      </box>
      <Show when={menuOpen()}>
        <CandidateMenu items={menuItems()} selected={selected()} width={width()} />
      </Show>
    </box>
  );
}
