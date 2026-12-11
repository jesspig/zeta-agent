import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { useTimeline } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { SPINNER_FRAME_MS, SPINNER_FRAMES } from "./loader";

/** 编辑器顶边框：空闲时是一条横线；工作时内嵌 spinner 与状态文案。 */
export function EditorBorder(props: {
  readonly status: "idle" | "streaming" | "tool";
  readonly width: number;
  /** Shell 模式：空闲时也显示 Shell 标签并转动。 */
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
  const prefix = () => (label().length > 0 ? `── ${frame()} ${label()} ` : "");
  const remainder = () => Math.max(0, props.width - prefix().length);
  return (
    <box height={1}>
      <Show when={label().length > 0} fallback={<text fg={theme.color("borderMuted")}>{"─".repeat(props.width)}</text>}>
        <text>
          <span style={{ fg: theme.color("borderMuted") }}>{"── "}</span>
          <span style={{ fg: theme.color("spinner") }}>{`${frame()} ${label()}`}</span>
          <span style={{ fg: theme.color("borderMuted") }}>{` ${"─".repeat(Math.max(0, remainder() - 1))}`}</span>
        </text>
      </Show>
    </box>
  );
}
