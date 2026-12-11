import { For, Show, createMemo, createSignal } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { fuzzyScore } from "./completion";
import { DialogShell } from "./components/dialog-shell";
import { useTheme } from "./theme-context";

export interface Command {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly group?: string;
  readonly shortcuts?: readonly string[];
  readonly suggested?: boolean;
  readonly disabled?: boolean;
}

export interface CommandSpecView {
  readonly name: string;
  readonly description: string;
  readonly category: string;
}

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

interface PaletteRow {
  readonly kind: "header" | "item";
  readonly label: string;
  readonly command?: Command;
  readonly selected?: boolean;
}

function orderedCommands(commands: readonly Command[], query: string): readonly Command[] {
  if (query.length > 0) return [...commands];
  const suggested = commands.filter((command) => command.suggested === true);
  return [...suggested, ...commands.filter((command) => command.suggested !== true)];
}

function isGrouped(commands: readonly Command[]): boolean {
  return commands.some((command) => command.group !== undefined || command.suggested === true);
}

export interface CommandPaletteViewProps {
  readonly commands: readonly Command[];
  readonly onRun: (command: Command) => void;
  readonly onCancel: () => void;
}

export function CommandPaletteView(props: CommandPaletteViewProps) {
  const theme = useTheme();
  const palette = createCommandPalette(props.commands);
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const dimensions = useTerminalDimensions();
  const results = createMemo(() => palette.filter(query()));
  const selectable = createMemo(() => orderedCommands(results(), query()));
  const grouped = createMemo(() => query().length === 0 && isGrouped(props.commands));

  const nextEnabled = (from: number, direction: 1 | -1): number => {
    const list = selectable();
    if (list.length === 0) return 0;
    for (let step = 1; step <= list.length; step += 1) {
      const index = ((from + direction * step) % list.length + list.length) % list.length;
      if (list[index]?.disabled !== true) return index;
    }
    return from;
  };

  const rows = createMemo<readonly PaletteRow[]>(() => {
    const list = selectable();
    if (!grouped()) {
      return list.map((command, index) => ({
        kind: "item",
        label: "",
        command,
        selected: index === cursor(),
      }));
    }
    const output: PaletteRow[] = [];
    let lastGroup: string | undefined;
    for (const command of list) {
      const group = command.suggested === true ? "建议" : command.group ?? "命令";
      if (group !== lastGroup) {
        output.push({ kind: "header", label: group });
        lastGroup = group;
      }
      output.push({
        kind: "item",
        label: "",
        command,
        selected: selectable().indexOf(command) === cursor(),
      });
    }
    return output;
  });

  const visibleRows = createMemo(() => {
    const height = Math.max(3, dimensions().height - 6);
    const all = rows();
    const selectedRow = Math.max(0, all.findIndex((row) => row.selected === true));
    const start = Math.max(0, Math.min(selectedRow - height + 1, all.length - height));
    return all.slice(start, start + height);
  });

  const move = (direction: 1 | -1): void => {
    setCursor((value) => nextEnabled(value, direction));
  };

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name === "up") {
      key.preventDefault();
      key.stopPropagation();
      move(-1);
    } else if (key.name === "down") {
      key.preventDefault();
      key.stopPropagation();
      move(1);
    } else if (key.name === "pageup") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.max(0, value - 5));
    } else if (key.name === "pagedown") {
      key.preventDefault();
      key.stopPropagation();
      setCursor((value) => Math.min(Math.max(0, selectable().length - 1), value + 5));
    } else if (key.name === "home") {
      key.preventDefault();
      key.stopPropagation();
      setCursor(0);
    } else if (key.name === "end") {
      key.preventDefault();
      key.stopPropagation();
      setCursor(Math.max(0, selectable().length - 1));
    } else if (key.name === "return") {
      key.preventDefault();
      key.stopPropagation();
      const command = selectable()[cursor()];
      if (command !== undefined && command.disabled !== true) props.onRun(command);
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

  const rowText = (command: Command): string => {
    const head = `${command.id}: ${command.title}`;
    const shortcuts = command.shortcuts?.join(", ") ?? "";
    if (shortcuts.length === 0) return head;
    return `${head}  ${shortcuts}`;
  };

  return (
    <DialogShell title="命令面板" hint="[↑↓] 选择  [Enter] 执行  [Esc] 取消">
      <text fg={theme.color("warning")}>{`> ${query()}`}</text>
      <Show when={visibleRows().length > 0} fallback={<text fg={theme.color("muted")}>无匹配命令</text>}>
        <For each={visibleRows()}>
          {(row) =>
            row.kind === "header" ? (
              <text fg={theme.color("mdHeading")}>{`[${row.label}]`}</text>
            ) : (
              <text
                fg={
                  row.command?.disabled === true
                    ? theme.color("dim")
                    : row.selected === true
                      ? theme.color("success")
                      : theme.color("text")
                }
              >
                {`${row.selected === true ? "> " : "  "}${rowText(row.command as Command)}`}
              </text>
            )
          }
        </For>
      </Show>
    </DialogShell>
  );
}
