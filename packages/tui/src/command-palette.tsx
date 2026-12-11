/**
 * 命令面板：命令过滤、选择状态与统一列表视图。
 *
 * 面板、斜杠命令与 footer 提示读取同一份命令元数据；
 * 未输入搜索词时建议命令复制到顶部「建议」分组，搜索后列表平铺。
 */
import { createMemo, createSignal } from "solid-js";
import { fuzzyScore } from "./completion";
import { ListDialog, type ListOption } from "./components/selectors/list-dialog";

export interface Command {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly group?: string;
  readonly shortcut?: string;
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

/** 建议命令值：未搜索时在列表顶部重复展示。 */
export function suggestedCommandIds(commands: readonly Command[]): readonly string[] {
  return commands.filter((command) => command.suggested === true).map((command) => command.id);
}

export function commandListOptions(commands: readonly Command[]): readonly ListOption[] {
  return commands.map((command) => {
    const footer =
      command.shortcut !== undefined
        ? command.shortcut
        : command.shortcuts !== undefined && command.shortcuts.length > 0
          ? command.shortcuts.join(", ")
          : undefined;
    return {
      value: command.id,
      title: command.id + ": " + command.title,
      ...(command.description !== undefined ? { description: command.description } : {}),
      ...(command.group !== undefined ? { category: command.group } : {}),
      searchText: [command.id, command.description].filter(Boolean).join(" "),
      ...(command.disabled === true ? { disabled: true } : {}),
      ...(footer !== undefined ? { footer } : {}),
    };
  });
}

export interface CommandPaletteViewProps {
  readonly commands: readonly Command[];
  readonly onRun: (command: Command) => void;
  readonly onCancel: () => void;
  readonly width?: number;
}

export function CommandPaletteView(props: CommandPaletteViewProps) {
  const options = createMemo(() => commandListOptions(props.commands));
  const suggested = createMemo(() => suggestedCommandIds(props.commands));
  return (
    <ListDialog
      title="命令面板"
      options={options()}
      suggested={suggested()}
      onSelect={(option) => {
        const command = props.commands.find((entry) => entry.id === option.value);
        if (command !== undefined) props.onRun(command);
      }}
      onCancel={props.onCancel}
      width={props.width ?? 60}
      placeholder="搜索命令…"
      emptyText="没有可用命令"
    />
  );
}
