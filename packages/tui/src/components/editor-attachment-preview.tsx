import { For, Show } from "solid-js";
import { previewSlots, type ImageAttachment } from "../attachments";
import { useTheme } from "../theme-context";

/**
 * 图片附件预览条：最多 3 个短标签，多余显示 +N；展开时列出全部名称。
 * 终端无法内嵌缩略图，这里以等宽标签代替；点击标签或 +N 由宿主定位并展开。
 */
export function EditorAttachmentPreview(props: {
  readonly attachments: readonly ImageAttachment[];
  readonly expanded?: boolean;
  readonly selected?: number;
  readonly onSelect?: (index: number) => void;
}) {
  const theme = useTheme();
  const slots = () => previewSlots(props.attachments);
  const label = (attachment: ImageAttachment, index: number) =>
    `图${index + 1} ${attachment.name}`;
  const count = () => props.attachments.length;
  const current = () => Math.min(Math.max(0, props.selected ?? 0), Math.max(0, count() - 1));
  const step = (delta: number): void => {
    if (count() === 0) return;
    props.onSelect?.((current() + delta + count()) % count());
  };
  const chip = (attachment: ImageAttachment, index: number) => (
    <box onMouseUp={() => props.onSelect?.(index)}>
      <text fg={props.selected === index ? theme.color("accent") : theme.color("muted")}>
        {label(attachment, index)}
      </text>
    </box>
  );
  return (
    <box height={props.expanded === true ? undefined : 1} flexDirection="column" flexShrink={0}>
      <Show
        when={props.expanded === true}
        fallback={
          <box flexDirection="row" gap={2}>
            <For each={slots().visible}>{(attachment, index) => chip(attachment, index())}</For>
            <Show when={slots().overflow > 0}>
              <box onMouseUp={() => props.onSelect?.(slots().visible.length)}>
                <text fg={theme.color("muted")}>{`+${slots().overflow}`}</text>
              </box>
            </Show>
          </box>
        }
      >
        <For each={props.attachments}>{(attachment, index) => chip(attachment, index())}</For>
        <Show when={count() > 1}>
          <box flexDirection="row" gap={2}>
            <box onMouseUp={() => step(-1)}>
              <text fg={theme.color("muted")}>‹ 上一张</text>
            </box>
            <box onMouseUp={() => step(1)}>
              <text fg={theme.color("muted")}>下一张 ›</text>
            </box>
          </box>
        </Show>
      </Show>
    </box>
  );
}