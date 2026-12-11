import { For, Show, createMemo } from "solid-js";
import { formatCandidateRow, type CandidateItem } from "../candidates";
import { useTheme } from "../theme-context";

const MAX_VISIBLE = 5;

/**
 * 候选菜单：斜杠命令与文件补全共用同一窗口化列表（最多五行，选中行随光标滚动，
 * 超出时底部显示序号）。是否打开由调用方 Show 控制，本组件只在条目非空时渲染。
 */
export function CandidateMenu(props: {
  readonly items: readonly CandidateItem[];
  readonly selected: number;
  readonly width: number;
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
  return (
    <Show when={props.items.length > 0}>
      <box flexDirection="column">
        <For each={visible().items}>
          {(item, index) => {
            const absolute = () => visible().offset + index();
            const isSelected = () => absolute() === props.selected;
            const row = () => formatCandidateRow(item, isSelected(), props.width);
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
