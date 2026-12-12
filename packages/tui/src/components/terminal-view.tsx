/**
 * 终端视图：把终端会话的输出渲染到右栏，并把按键转发给会话。
 *
 * - 只显示末尾若干行，按面板宽高裁剪，超宽行截断到显示宽度；
 * - 仅在聚焦时转发按键：字符、回车、退格、方向键、Tab 与 Ctrl+字母；
 * - 会话由宿主创建（真实 PTY 或测试替身），视图不直接启动进程。
 */
import { For, createEffect, createMemo, createSignal } from "solid-js";
import { useKeyboard, usePaste } from "@opentui/solid";
import { truncateToWidth } from "../display-width";
import { useTheme } from "../theme-context";

export interface TerminalSession {
  readonly output: () => string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

interface TerminalViewProps {
  readonly session: TerminalSession;
  readonly focused?: boolean;
  readonly width: number;
  readonly height: number;
}

interface TerminalKey {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
}

/** 按键到终端字节：方向键用 CSI 序列，Ctrl+字母取 ASCII 控制码。 */
function terminalInputFor(key: TerminalKey): string | undefined {
  if (key.ctrl === true && key.name.length === 1) {
    const code = key.name.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  }
  switch (key.name) {
    case "return":
    case "enter":
      return "\r";
    case "tab":
      return "\t";
    case "backspace":
      return "\u007f";
    case "escape":
      return "\u001b";
    case "up":
      return "\u001b[A";
    case "down":
      return "\u001b[B";
    case "right":
      return "\u001b[C";
    case "left":
      return "\u001b[D";
    case "home":
      return "\u001b[H";
    case "end":
      return "\u001b[F";
    case "delete":
      return "\u001b[3~";
    default:
      return key.name.length === 1 ? key.name : undefined;
  }
}

export function TerminalView(props: TerminalViewProps) {
  const theme = useTheme();
  // 回看偏移：0 表示跟随底部；程序未请求鼠标上报时滚轮滚动本地缓冲。
  const [offset, setOffset] = createSignal(0);
  const lines = createMemo(() => props.session.output().split("\n"));
  const maxOffset = () => Math.max(0, lines().length - props.height);
  const windowStart = () => Math.max(0, lines().length - props.height - Math.min(offset(), maxOffset()));
  const rows = createMemo(() =>
    lines()
      .slice(windowStart(), windowStart() + props.height)
      .map((line) => truncateToWidth(line, props.width)),
  );
  createEffect(() => {
    props.session.resize(props.width, props.height);
  });
  // 粘贴原样写入终端程序；焦点不在终端时不接管。
  usePaste((event) => {
    if (props.focused !== true) return;
    const text = new TextDecoder().decode(event.bytes);
    if (text.length === 0) return;
    props.session.write(text);
  });
  useKeyboard((key) => {
    if (props.focused !== true || key.eventType === "release") return;
    const data = terminalInputFor(key);
    if (data === undefined) return;
    key.preventDefault();
    key.stopPropagation();
    props.session.write(data);
  });
  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      onMouseScroll={(event) => {
        const direction = event.scroll?.direction;
        if (direction === "up") setOffset((value) => Math.min(maxOffset(), value + 3));
        else if (direction === "down") setOffset((value) => Math.max(0, value - 3));
      }}
    >
      <For each={rows()}>{(row) => <text fg={theme.color("text")}>{row}</text>}</For>
    </box>
  );
}