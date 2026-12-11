import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import { useOsc } from "../osc-context";
import { foldBracketedPaste, graphemeSafeTruncate, killRing, undoStack } from "../paste";
import { filterSlashCommands, slashQuery, type SlashCommand } from "../slash";
import {
  applyMentionCandidate,
  filterFileCandidates,
  findMentionTrigger,
  formatCandidateRow,
  toCommandCandidate,
  toFileCandidate,
  type CandidateItem,
  type FileCandidate,
  type FileSearchFn,
} from "../candidates";
import { useTheme } from "../theme-context";
import { EditorBorder } from "./editor-border";
import { createEditorState, resolveSubmitMode } from "./editor-state";
import { truncateWithGap } from "./footer";
import type { EditorHandle, SubmitMode } from "./editor-state";

export type { EditorHandle, SubmitMode, FollowUpEntry, FollowUpQueue } from "./editor-state";

/** 宿主 Shell 执行结果（IF-06）：成功标记与回显文本由宿主负责截断。 */
export interface ShellRunResult {
  readonly ok: boolean;
  readonly output: string;
}

export type ShellCommandFn = (command: string) => Promise<ShellRunResult> | ShellRunResult;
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
  /** 文件补全搜索（IF-05）；缺省时 @ 触发但候选为空态。 */
  readonly fileSearch?: FileSearchFn;
  /** Shell 模式执行回调（IF-06）；缺省时感叹号提交报错并保留输入。 */
  readonly onShellCommand?: ShellCommandFn;
  /** Shell 结果回显回调：交给宿主以通知条目呈现。 */
  readonly onShellResult?: (command: string, result: ShellRunResult) => void;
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
  const [shellMode, setShellMode] = createSignal(false);
  const refreshQueuedCount = () => setQueuedCount(editorState.followUps.size());
  const placeholderPool = () =>
    props.placeholders !== undefined && props.placeholders.length > 0 ? props.placeholders : [props.placeholder ?? "输入消息，/ 查看命令"];
  const currentPlaceholder = () => {
    if (shellMode()) return "Shell 命令，Esc 退出";
    const pool = placeholderPool();
    return pool[placeholderIndex() % pool.length] ?? pool[0]!;
  };
  const metaWidth = () => (measuredWidth() > 0 ? measuredWidth() : width());
  const metaVisible = () =>
    dimensions().height >= 14 &&
    ((props.metaLabel !== undefined && props.metaLabel.length > 0) || queuedCount() > 0);
  const metaText = () => {
    const right = queuedCount() > 0 ? `排队 ${queuedCount()}` : (props.status ?? "idle") !== "idle" ? "Esc 中止" : "";
    return truncateWithGap(props.metaLabel ?? "", right, metaWidth());
  };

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
  let mentionSeq = 0;
  createEffect(() => {
    const trigger = mention();
    const search = props.fileSearch;
    if (trigger === null || search === undefined) {
      setFileResults([]);
      return;
    }
    const id = ++mentionSeq;
    void Promise.resolve(search(trigger.query))
      .then((found) => {
        if (id === mentionSeq) setFileResults(filterFileCandidates(found, trigger.query));
      })
      .catch(() => {
        if (id === mentionSeq) setFileResults([]);
      });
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
    const shellCommand = shellMode() ? value : value.startsWith("!") ? value.slice(1).trim() : null;
    if (shellCommand !== null && shellCommand.length > 0) {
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

    if (shellMode() && key.name === "backspace" && (area?.plainText ?? text()).length === 0) { consume(key); setShellMode(false); return; }

    if (key.name === "up" && (key.meta || key.option)) {
      consume(key);
      // Shell 模式下禁止取回排队提示词（与规格互斥一致）。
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

  const commandRow = (item: CandidateItem, index: number) =>
    formatCandidateRow(item, index === selected(), width());

  const visibleCommands = createMemo(() => {
    const items = menuItems();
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
      <EditorBorder status={props.status ?? "idle"} width={width()} shell={shellMode()} />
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
      <Show when={menuOpen() && menuItems().length > 0}>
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
          <Show when={menuItems().length > MAX_VISIBLE_COMMANDS}>
            <text fg={theme.color("muted")}>
              {`  (${selected() + 1}/${menuItems().length})`}
            </text>
          </Show>
        </box>
      </Show>
    </box>
  );
}
