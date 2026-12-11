import { For, Show, createMemo, createSignal } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import type { JSX } from "solid-js";
import { useTheme } from "../theme-context";
import { filterTimelineItems, type TimelineItem } from "../transcript-navigation";
import type { TimelineDisplayEntry } from "../timeline";

function OverlayShell(props: {
  readonly title: string;
  readonly hint?: string;
  readonly width?: number;
  readonly height?: number;
  readonly top?: boolean;
  readonly onClose: () => void;
  readonly children: JSX.Element;
}) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = () => Math.max(20, Math.min(props.width ?? 56, dimensions().width - 2));
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width="100%"
      height="100%"
      alignItems="center"
      justifyContent={props.top === true ? "flex-start" : "center"}
      backgroundColor={theme.color("overlay")}
      onMouseUp={() => props.onClose()}
    >
      <box
        flexDirection="column"
        border={true}
        borderColor={theme.color("borderAccent")}
        backgroundColor={theme.color("bgRaised")}
        title={props.title}
        bottomTitle={props.hint}
        width={width()}
        height={props.height}
        onMouseUp={(event) => event.stopPropagation()}
      >
        {props.children}
      </box>
    </box>
  );
}

function formatTime(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return "";
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface TranscriptTimelineProps {
  readonly items: readonly TimelineItem[];
  readonly onJump: (entryIndex: number) => void;
  readonly onClose: () => void;
}

/** 会话时间线对话框：全部用户消息，最新在前；可搜索过滤，确认后跳转。 */
export function TranscriptTimeline(props: TranscriptTimelineProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const filtered = createMemo(() => filterTimelineItems(props.items, query()));
  const pageSize = createMemo(() => Math.max(1, Math.min(filtered().length, dimensions().height - 8)));
  const windowStart = createMemo(() =>
    Math.min(Math.max(0, cursor() - pageSize() + 1), Math.max(0, filtered().length - pageSize())),
  );
  const visible = createMemo(() =>
    filtered()
      .slice(windowStart(), windowStart() + pageSize())
      .map((item, offset) => ({ item, selected: windowStart() + offset === cursor() })),
  );

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      props.onClose();
      return;
    }
    if (key.name === "up") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.max(0, value - 1));
      return;
    }
    if (key.name === "down") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.min(Math.max(0, filtered().length - 1), value + 1));
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      const item = filtered()[cursor()];
      if (item !== undefined) props.onJump(item.entryIndex);
      return;
    }
    if (key.name === "backspace") {
      key.preventDefault();
      key.stopPropagation();
      setQuery((value) => value.slice(0, -1));
      setCursor(0);
      return;
    }
    if (key.name.length === 1 && !key.ctrl && !key.meta) {
      key.preventDefault();
      key.stopPropagation();
      setQuery((value) => value + key.name);
      setCursor(0);
    }
  });

  return (
    <OverlayShell title="会话时间线" hint="[↑↓] 选择  [Enter] 跳转  [Esc] 关闭" width={dimensions().width - 4} height={dimensions().height - 6} top={true} onClose={props.onClose}>
      <box flexDirection="column" flexGrow={1} minHeight={0}>
        <text fg={theme.color("warning")}>{`搜索: ${query()}`}</text>
        <Show when={filtered().length === 0}>
          <text fg={theme.color("muted")}>无匹配消息</text>
        </Show>
        <For each={visible()}>
          {(row) => (
            <text fg={row.selected ? theme.color("success") : theme.color("text")}>
              {`${row.selected ? "> " : "  "}${formatTime(row.item.at)} ${row.item.summary}`}
            </text>
          )}
        </For>
      </box>
    </OverlayShell>
  );
}

export type MessageActionId = "jump" | "revert" | "copy" | "fork";

interface MessageAction {
  readonly id: MessageActionId;
  readonly label: string;
}

/** 消息操作菜单项：分叉只对用户消息可用。 */
function messageActions(entry: TimelineDisplayEntry): readonly MessageAction[] {
  const actions: MessageAction[] = [
    { id: "jump", label: "跳到该消息" },
    { id: "revert", label: "回退到该消息" },
    { id: "copy", label: "复制" },
  ];
  if (entry.kind === "user") actions.push({ id: "fork", label: "分叉" });
  return actions;
}

interface MessageActionMenuProps {
  readonly entry: TimelineDisplayEntry;
  readonly onAction: (id: MessageActionId) => void;
  readonly onClose: () => void;
}

export function MessageActionMenu(props: MessageActionMenuProps) {
  const theme = useTheme();
  const actions = createMemo(() => messageActions(props.entry));
  const [cursor, setCursor] = createSignal(0);
  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      props.onClose();
      return;
    }
    if (key.name === "up") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.max(0, value - 1));
      return;
    }
    if (key.name === "down") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.min(actions().length - 1, value + 1));
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      const action = actions()[cursor()];
      if (action !== undefined) props.onAction(action.id);
    }
  });
  return (
    <OverlayShell title="消息操作" hint="[↑↓] 选择  [Enter] 执行  [Esc] 关闭" width={40} onClose={props.onClose}>
      <For each={actions()}>
        {(action, index) => (
          <text fg={index() === cursor() ? theme.color("success") : theme.color("text")}>
            {`${index() === cursor() ? "> " : "  "}${action.label}`}
          </text>
        )}
      </For>
    </OverlayShell>
  );
}