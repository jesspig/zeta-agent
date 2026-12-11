import { For, Show, createMemo } from "solid-js";
import { formatCandidateRow, type CandidateItem } from "../candidates";
import { useTheme } from "../theme-context";

const MAX_VISIBLE = 10;

export function CandidateMenu(props: {
  readonly items: readonly CandidateItem[];
  readonly selected: number;
  readonly width: number;
  readonly emptyText?: string;
  readonly confirmDelete?: string | null;
}) {
  const theme = useTheme();
  const visible = createMemo(() => {
    const items = props.items;
    if (items.length <= MAX_VISIBLE) return { items, offset: 0 };
    const offset = Math.max(
      0,
      Math.min(props.selected - Math.floor(MAX_VISIBLE / 2), items.length - MAX_VISIBLE),
    );
    return { items: items.slice(offset, offset + MAX_VISIBLE), offset };
  });
  const confirming = (item: CandidateItem): boolean =>
    props.confirmDelete !== undefined && props.confirmDelete !== null && props.confirmDelete === item.id.replace(/^@/, "");
  return (
    <Show
      when={props.items.length > 0}
      fallback={
        <Show when={props.emptyText !== undefined}>
          <text fg={theme.color("muted")}>{props.emptyText}</text>
        </Show>
      }
    >
      <box flexDirection="column">
        <For each={visible().items}>
          {(item, index) => {
            const absolute = () => visible().offset + index();
            const isSelected = () => absolute() === props.selected;
            const row = () => {
              const base = formatCandidateRow(item, isSelected(), props.width);
              return confirming(item)
                ? { ...base, description: "再次 Ctrl+D 删除" }
                : base;
            };
            return (
              <text>
                <span style={{ fg: isSelected() ? theme.color("accent") : undefined }}>
                  {`${row().prefix}${row().primary}`}
                </span>
                <span style={{ fg: theme.color(isSelected() ? "accent" : "muted") }}>
                  {`${row().spacing}${row().description}`}
                </span>
              </text>
            );
          }}
        </For>
        <Show when={props.items.length > MAX_VISIBLE}>
          <text fg={theme.color("muted")}>{`  (${props.selected + 1}/${props.items.length})`}</text>
        </Show>
      </box>
    </Show>
  );
}