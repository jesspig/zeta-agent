import { For, Show } from "solid-js";
import { previewSlots, type ImageAttachment } from "../attachments";
import { useTheme } from "../theme-context";

/**
 * 图片附件预览条：最多 3 个短标签，多余显示 +N；展开时列出全部名称。
 * 终端无法内嵌缩略图，这里以等宽标签代替，点击交互由宿主决定。
 */
export function EditorAttachmentPreview(props: {
  readonly attachments: readonly ImageAttachment[];
  readonly expanded?: boolean;
}) {
  const theme = useTheme();
  const slots = () => previewSlots(props.attachments);
  const label = (attachment: ImageAttachment, index: number) =>
    `图${index + 1} ${attachment.name}`;
  return (
    <box height={props.expanded === true ? undefined : 1} flexDirection="column" flexShrink={0}>
      <Show
        when={props.expanded === true}
        fallback={
          <text fg={theme.color("muted")}>
            {[
              ...slots().visible.map((attachment, index) => label(attachment, index)),
              ...(slots().overflow > 0 ? [`+${slots().overflow}`] : []),
            ].join("  ")}
          </text>
        }
      >
        <For each={props.attachments}>
          {(attachment, index) => (
            <text fg={theme.color("muted")}>{label(attachment, index())}</text>
          )}
        </For>
      </Show>
    </box>
  );
}
