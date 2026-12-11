import { createSignal, onMount } from "solid-js";
import { useTimeline } from "@opentui/solid";
import { SPINNER_FRAME_MS, SPINNER_FRAMES, spinnerFrameAt } from "../animation";
import { useTheme } from "../theme-context";

export { SPINNER_FRAME_MS, SPINNER_FRAMES };
const CYCLE_MS = SPINNER_FRAMES.length * SPINNER_FRAME_MS;

export function spinnerAtMs(elapsedMs: number): string {
  return spinnerFrameAt(elapsedMs);
}

export function formatCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

interface LoaderProps {
  readonly label?: string;
  /** false 时显示静态省略号；默认开启动画。 */
  readonly animations?: boolean;
}

export function Loader(props: LoaderProps) {
  const theme = useTheme();
  const [frame, setFrame] = createSignal<string>(SPINNER_FRAMES[0]);

  const timeline = useTimeline({
    duration: CYCLE_MS,
    loop: true,
    autoplay: true,
  });
  onMount(() => {
    for (let i = 0; i < SPINNER_FRAMES.length; i += 1) {
      timeline.call(() => setFrame(SPINNER_FRAMES[i] ?? SPINNER_FRAMES[0]), i * SPINNER_FRAME_MS);
    }
  });

  return (
    <box flexDirection="row" height={1}>
      <text fg={theme.color("spinner")}>{props.animations === false ? "…" : frame()}</text>
      {props.label ? <text fg={theme.color("muted")}> {props.label}</text> : null}
    </box>
  );
}

interface CountdownTimerProps {
  readonly remainingMs: number;
}

export function CountdownTimer(props: CountdownTimerProps) {
  const theme = useTheme();
  return (
    <box height={1}>
      <text fg={theme.color("warning")}>{formatCountdown(props.remainingMs)}</text>
    </box>
  );
}
