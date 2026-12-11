import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { useTimeline } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { SPINNER_FRAME_MS, SPINNER_FRAMES } from "./loader";

/**
 * 输入框内状态行：工作或 Shell 状态时在框内顶行显示转动标记与标签；
 * 空闲普通态渲染零高度，不占用输入框内空间。
 */
export function EditorBorder(props: {
  readonly status: "idle" | "streaming" | "tool";
  readonly shell?: boolean;
}) {
  const theme = useTheme();
  const [frame, setFrame] = createSignal<string>(SPINNER_FRAMES[0]);
  const timeline = useTimeline({ duration: 800, loop: true, autoplay: true });
  onMount(() => {
    for (let index = 0; index < SPINNER_FRAMES.length; index += 1) {
      timeline.call(() => setFrame(SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0]), index * SPINNER_FRAME_MS);
    }
  });
  createEffect(() => {
    if (props.status === "idle" && props.shell !== true) timeline.pause();
    else timeline.play();
  });
  onCleanup(() => timeline.pause());

  const label = () => {
    if (props.shell === true) return "Shell";
    if (props.status === "tool") return "Running tool";
    if (props.status === "streaming") return "Working";
    return "";
  };
  return (
    <Show when={label().length > 0} fallback={<box height={0} />}>
      <text>
        <span style={{ fg: theme.color("spinner") }}>{`${frame()} ${label()}`}</span>
      </text>
    </Show>
  );
}
