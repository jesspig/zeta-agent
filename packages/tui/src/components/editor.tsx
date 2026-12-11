import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { useKeyboard, usePaste, useTerminalDimensions, useTimeline } from "@opentui/solid";
import { useOsc } from "../osc-context";
import { foldBracketedPaste, graphemeSafeTruncate, killRing, undoStack } from "../paste";
import {
  applySlashCommand,
  filterSlashCommands,
  slashCommandDescription,
  slashCommandLabel,
  slashQuery,
  type SlashCommand,
} from "../slash";
import { useTheme } from "../theme-context";
import { SPINNER_FRAME_MS, SPINNER_FRAMES } from "./loader";
import { createEditorState, resolveSubmitMode } from "./editor-state";
import { truncateWithGap } from "./footer";
import type { EditorHandle, SubmitMode } from "./editor-state";

export type { EditorHandle, SubmitMode, FollowUpEntry, FollowUpQueue } from "./editor-state";
export { resolveSubmitMode, enqueueFollowUp, createFollowUpQueue, drainQueue, createEditorState } from "./editor-state";

interface ZetaEditorProps {
  readonly onSubmit?: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>;
  /** 区分 steer / follow-up 的提交入口；缺省时两种模式都回落到 onSubmit。 */
  readonly onSubmitWithMode?: (text: string, mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  /** 宿主拒绝或提交失败时保留草稿，并把错误交给宿主展示。 */
  readonly onSubmitError?: (error: unknown) => void;
  readonly placeholder?: string;
  /** 占位轮换池；非空时覆盖 placeholder，成功提交后轮换下一项。 */
  readonly placeholders?: readonly string[];
  /** 编辑器下方元信息标签（供应商、模型、思考强度档位拼接结果）；空时不渲染元信息行。 */
  readonly metaLabel?: string;
  /** 斜杠命令候选来源；缺省时不显示候选列表。 */
  readonly commands?: readonly SlashCommand[];
  /** 工作状态：在顶边框内显示 spinner 与标签。 */
  readonly status?: "idle" | "streaming" | "tool";
  /** 文本变化回调（用于外部感知是否为空等）。 */
  readonly onChange?: (text: string) => void;
  /** Esc 在候选关闭时的语义（中止当前运行）。 */
  readonly onEscape?: () => void;
  /** 供宿主读取/清空当前文本。 */
  readonly onHandle?: (handle: EditorHandle) => void;
}

const MAX_VISIBLE_COMMANDS = 5;

interface TextAreaLike {
  plainText: string;
  setText(text: string): void;
  insertText(text: string): void;
  focus(): void;
  gotoBufferEnd?(): void;
  logicalCursor: { readonly row: number; readonly col: number };
}

/** 编辑器顶边框：空闲时是一条横线；工作时内嵌 spinner 与状态文案。 */
function EditorBorder(props: { readonly status: "idle" | "streaming" | "tool"; readonly width: number }) {
  const theme = useTheme();
  const [frame, setFrame] = createSignal<string>(SPINNER_FRAMES[0]);
  const timeline = useTimeline({ duration: 800, loop: true, autoplay: true });
  onMount(() => {
    for (let index = 0; index < SPINNER_FRAMES.length; index += 1) {
      timeline.call(() => setFrame(SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0]), index * SPINNER_FRAME_MS);
    }
  });
  createEffect(() => {
    if (props.status === "idle") timeline.pause();
    else timeline.play();
  });
  onCleanup(() => timeline.pause());

  const label = () => {
    if (props.status === "tool") return "Running tool";
    if (props.status === "streaming") return "Working";
    return "";
  };
  const prefix = () => (label().length > 0 ? `── ${frame()} ${label()} ` : "");
  const remainder = () => Math.max(0, props.width - prefix().length);
  return (
    <box height={1}>
      <Show when={label().length > 0} fallback={<text fg={theme.color("borderMuted")}>{"─".repeat(props.width)}</text>}>
        <text>
          <span style={{ fg: theme.color("borderMuted") }}>{"── "}</span>
          <span style={{ fg: theme.color("spinner") }}>{`${frame()} ${label()}`}</span>
          <span style={{ fg: theme.color("borderMuted") }}>{` ${"─".repeat(Math.max(0, remainder() - 1))}`}</span>
        </text>
      </Show>
    </box>
  );
}

/**
 * 生产编辑器：Textarea 承载文本与光标，外部状态承载历史/kill-ring/paste。
 * 斜杠命令候选在底边框之下展开（与目标终端 UI 一致），↑/↓ 选择、Tab/Enter 应用、Esc 关闭。
 */
export function ZetaEditor(props: ZetaEditorProps) {
  const theme = useTheme();
  const osc = useOsc();
  const dimensions = useTerminalDimensions();
  const width = createMemo(() => Math.max(20, dimensions().width));
  // 生产编辑器复用已实现的状态机：历史、follow-up 队列、abort 退回均由同一实例持有。
  const editorState = createEditorState();
  const history = editorState.history;
  const ring = killRing();
  const undo = undoStack();
  let area: TextAreaLike | null = null;
  let submitting = false;
  const [text, setText] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [placeholderIndex, setPlaceholderIndex] = createSignal(0);
  const [queuedCount, setQueuedCount] = createSignal(0);
  const [measuredWidth, setMeasuredWidth] = createSignal(0);
  const refreshQueuedCount = () => setQueuedCount(editorState.followUps.size());
  const placeholderPool = () =>
    props.placeholders !== undefined && props.placeholders.length > 0
      ? props.placeholders
      : [props.placeholder ?? "输入消息，/ 查看命令"];
  const currentPlaceholder = () => {
    const pool = placeholderPool();
    return pool[placeholderIndex() % pool.length] ?? pool[0]!;
  };
  const metaWidth = () => (measuredWidth() > 0 ? measuredWidth() : width());
  const metaVisible = () =>
    dimensions().height >= 14 &&
    ((props.metaLabel !== undefined && props.metaLabel.length > 0) || queuedCount() > 0);
  const metaText = () => {
    const right =
      queuedCount() > 0
        ? `排队 ${queuedCount()}`
        : (props.status ?? "idle") !== "idle"
          ? "Esc 中止"
          : "";
    return truncateWithGap(props.metaLabel ?? "", right, metaWidth());
  };

  const commands = createMemo<readonly SlashCommand[]>(() => props.commands ?? []);
  const query = createMemo(() => slashQuery(text()));
  const filtered = createMemo<readonly SlashCommand[]>(() => {
    const current = query();
    if (current === null || commands().length === 0) return [];
    return filterSlashCommands(commands(), current.prefix);
  });

  const syncText = (next: string): void => {
    setText(next);
    props.onChange?.(next);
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
      // setText 会把光标重置到开头；补全/历史回填后必须回到末尾。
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
    const value = (overrideText ?? currentText).trim();
    if (value.length === 0) return;
    const handler = props.onSubmitWithMode ?? props.onSubmit;
    if (handler === undefined) return;
    submitting = true;
    try {
      const accepted = await handler(value, mode);
      if (accepted === false) return;
      editorState.setValue(value);
      editorState.submitWithMode(mode);
      refreshQueuedCount();
      setPlaceholderIndex((index) => (index + 1) % Math.max(1, placeholderPool().length));
      if ((area?.plainText ?? text()) === currentText) setAreaText("");
    } catch (error) {
      props.onSubmitError?.(error);
    } finally {
      submitting = false;
    }
  };

  const applySelected = (submitAfter: boolean): boolean => {
    const items = filtered();
    const item = items[selected()];
    if (item === undefined) return false;
    if (submitAfter) {
      submitWithMode("steer", `/${item.name}`);
    } else {
      setAreaText(applySlashCommand(item));
    }
    setMenuOpen(false);
    return true;
  };

  props.onHandle?.({
    value: () => area?.plainText ?? text(),
    setValue: (value) => setAreaText(value),
    onKey: () => false,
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

    // 候选列表打开时优先处理导航与确认。
    if (menuOpen()) {
      if (key.name === "up") {
        consume(key);
        setSelected((index) => {
          const size = filtered().length;
          if (size === 0) return 0;
          return (index - 1 + size) % size;
        });
        return;
      }
      if (key.name === "down") {
        consume(key);
        setSelected((index) => {
          const size = filtered().length;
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
      // abort 时 follow-up 队列整队退回编辑器，不丢失排队输入。
      editorState.setValue(area?.plainText ?? text());
      const restored = editorState.abort();
      refreshQueuedCount();
      if (restored !== (area?.plainText ?? text())) setAreaText(restored);
      props.onEscape?.();
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      const mode = resolveSubmitMode(key);
      // Shift+Enter 保留为换行；Alt/Option+Enter 走 follow-up 队列。
      if (mode === null) return;
      consume(key);
      submitWithMode(mode);
      return;
    }

    if (key.name === "up" && (key.meta || key.option)) {
      consume(key);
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
      // 选择即复制：把当前输入/选区写入系统剪贴板（OSC 52）。
      consume(key);
      const selected = area?.plainText ?? text();
      if (selected.length > 0) osc.copySelection(selected);
      return;
    }

    if (key.ctrl && key.name === "c") {
      // 与目标终端 UI 一致：Ctrl+C 清空编辑器（退出用 Ctrl+D）。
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
    const raw = decoder.decode(event.bytes);
    if (raw.length === 0) return;
    const folded = foldBracketedPaste(raw);
    event.preventDefault();
    insert(folded.text);
  });

  const commandRow = (item: SlashCommand, index: number) => {
    const primary = slashCommandLabel(item);
    const description = slashCommandDescription(item);
    const isSelected = index === selected();
    const prefix = isSelected ? "→ " : "  ";
    if (description === undefined || width() <= 40) {
      return { prefix, primary, spacing: "", description: "" };
    }
    const primaryWidth = 32;
    const truncatedPrimary = graphemeSafeTruncate(primary, primaryWidth - 2);
    const available = Math.max(1, width() - prefix.length - primaryWidth - 2);
    return {
      prefix,
      primary: truncatedPrimary,
      spacing: " ".repeat(Math.max(1, primaryWidth - truncatedPrimary.length)),
      description: graphemeSafeTruncate(description, available),
    };
  };

  const visibleCommands = createMemo(() => {
    const items = filtered();
    if (items.length <= MAX_VISIBLE_COMMANDS) {
      return { items, offset: 0 };
    }
    const offset = Math.max(0, Math.min(selected() - Math.floor(MAX_VISIBLE_COMMANDS / 2), items.length - MAX_VISIBLE_COMMANDS));
    return { items: items.slice(offset, offset + MAX_VISIBLE_COMMANDS), offset };
  });

  return (
    <box
      flexDirection="column"
      flexShrink={0}
      onSizeChange={function (this: { readonly width: number }) {
        setMeasuredWidth(this.width);
      }}
    >
      <EditorBorder status={props.status ?? "idle"} width={width()} />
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
      <box height={1}>
        <text fg={theme.color("borderMuted")}>{"─".repeat(width())}</text>
      </box>
      <Show when={metaVisible()}>
        <box height={1} flexShrink={0}>
          <text fg={theme.color("muted")}>{metaText()}</text>
        </box>
      </Show>
      <Show when={menuOpen() && filtered().length > 0}>
        <box flexDirection="column">
          <For each={visibleCommands().items}>
            {(item, index) => {
              const actual = () => index() + visibleCommands().offset;
              const row = () => commandRow(item, actual());
              const selectedRow = () => actual() === selected();
              return (
                <text>
                  <span style={{ fg: selectedRow() ? theme.color("accent") : undefined }}>
                    {`${row().prefix}${row().primary}`}
                  </span>
                  <span style={{ fg: theme.color(selectedRow() ? "accent" : "muted") }}>
                    {`${row().spacing}${row().description}`}
                  </span>
                </text>
              );
            }}
          </For>
          <Show when={filtered().length > MAX_VISIBLE_COMMANDS}>
            <text fg={theme.color("muted")}>
              {`  (${selected() + 1}/${filtered().length})`}
            </text>
          </Show>
        </box>
      </Show>
    </box>
  );
}
