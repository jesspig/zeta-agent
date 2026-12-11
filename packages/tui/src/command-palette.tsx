import { For, createMemo, createSignal } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { fuzzyScore } from "./completion";
import { DialogShell } from "./components/dialog-shell";
import { useTheme } from "./theme-context";

export interface Command {
  readonly id: string;
  readonly title: string;
}

/** 命令规格的展示视图（与 @zeta-agent/agent 的 CommandSpec 解耦，避免 UI 依赖具体结构）。 */
export interface CommandSpecView {
  readonly name: string;
  readonly description: string;
  readonly category: string;
}

/** 把命令注册表规格映射为命令面板条目：id=命令名，title=描述。 */
export function toPaletteCommands(specs: readonly CommandSpecView[]): readonly Command[] {
  return specs.map((spec) => ({ id: spec.name, title: spec.description }));
}

export interface CommandPalette {
  filter(query: string): readonly Command[];
  select(id: string): Command | undefined;
  selected(): Command | undefined;
}

export function createCommandPalette(commands: readonly Command[]): CommandPalette {
  const [selectedId, setSelectedId] = createSignal<string | undefined>(undefined);
  return {
    filter(query) {
      if (query.length === 0) return [...commands];
      return [...commands]
        .filter((command) => fuzzyScore(query, command.title) >= 0 || fuzzyScore(query, command.id) >= 0)
        .sort((a, b) => Math.max(fuzzyScore(query, b.title), fuzzyScore(query, b.id)) - Math.max(fuzzyScore(query, a.title), fuzzyScore(query, a.id)));
    },
    select(id) {
      const found = commands.find((command) => command.id === id);
      if (found) setSelectedId(id);
      return found;
    },
    selected() {
      const id = selectedId();
      return id === undefined ? undefined : commands.find((command) => command.id === id);
    },
  };
}

export interface CommandPaletteViewProps {
  readonly commands: readonly Command[];
  readonly onRun: (command: Command) => void;
  readonly onCancel: () => void;
}

/** 可交互命令面板：↑↓ 导航、Enter 执行、Esc 取消、普通字符增量搜索。 */
export function CommandPaletteView(props: CommandPaletteViewProps) {
  const theme = useTheme();
  const palette = createCommandPalette(props.commands);
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const results = createMemo(() => palette.filter(query()));
  // 窗口化：对话框总高 = 结果行 + 查询行 + 边框两行 + 底部提示行，矮屏时按终端高截断可见行并随光标滚动。
  const dimensions = useTerminalDimensions();
  const visibleCount = createMemo(() => Math.max(1, Math.min(results().length, dimensions().height - 5)));
  const visible = createMemo(() => {
    const count = visibleCount();
    const start = Math.min(Math.max(0, cursor() - count + 1), Math.max(0, results().length - count));
    return results().slice(start, start + count).map((command, index) => ({
      command,
      selected: start + index === cursor(),
    }));
  });

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name === "up") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.max(0, value - 1));
    } else if (key.name === "down") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.min(Math.max(0, results().length - 1), value + 1));
    } else if (key.name === "return") {
      key.preventDefault();
      key.stopPropagation();
      const command = results()[cursor()];
      if (command !== undefined) props.onRun(command);
    } else if ((key.ctrl && key.name === "c") || key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      props.onCancel();
    } else if (key.name === "backspace") {
      key.preventDefault();
      key.stopPropagation();
      setQuery((value) => value.slice(0, -1));
      setCursor(0);
    } else if (key.name.length === 1 && !key.ctrl && !key.meta) {
      key.preventDefault();
      key.stopPropagation();
      setQuery((value) => value + key.name);
      setCursor(0);
    }
  });

  return (
    <DialogShell title="命令面板" hint="[↑↓] 选择  [Enter] 执行  [Esc] 取消">
      <text fg={theme.color("warning")}>{`> ${query()}`}</text>
      <For each={visible()}>
        {(row) => (
          <text fg={row.selected ? theme.color("success") : theme.color("text")}>
            {`${row.selected ? "> " : "  "}${row.command.id}: ${row.command.title}`}
          </text>
        )}
      </For>
    </DialogShell>
  );
}
