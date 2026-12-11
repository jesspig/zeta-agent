import { Show, createSignal, type JSX } from "solid-js";
import {
  SEPARATOR_WIDTH,
  defaultPanelWidth,
  isDoubleClick,
  type PanelPresentation,
  type RightPanelState,
} from "../panel";
import { useTheme } from "../theme-context";

export interface RightPanelProps {
  readonly state: RightPanelState;
  readonly availableWidth: number;
  readonly children?: JSX.Element;
  readonly terminal?: JSX.Element;
  readonly onFocus?: (region: "session" | "right") => void;
  readonly onClose?: () => void;
  readonly onResize?: (width: number) => void;
  readonly onPresentation?: (presentation: PanelPresentation) => void;
}

export function RightPanel(props: RightPanelProps) {
  const theme = useTheme();
  const [lastClick, setLastClick] = createSignal<number | undefined>(undefined);
  const title = () => (props.state.kind === "terminal" ? "终端" : "面板");
  const header = (
    <box flexDirection="row" height={1} flexShrink={0}>
      <box flexGrow={1} onMouseUp={() => props.onFocus?.("right")}>
        <text fg={props.state.focus === "right" ? theme.color("accent") : theme.color("muted")}>{title()}</text>
      </box>
      <Show when={props.state.presentation === "parallel"}>
        <box onMouseUp={() => props.onPresentation?.("fullscreen")}>
          <text fg={theme.color("muted")}>[全屏]</text>
        </box>
      </Show>
      <Show when={props.state.presentation === "fullscreen"}>
        <box onMouseUp={() => props.onPresentation?.("parallel")}>
          <text fg={theme.color("muted")}>[并排]</text>
        </box>
      </Show>
      <box onMouseUp={() => props.onClose?.()}>
        <text fg={theme.color("muted")}> ×</text>
      </box>
    </box>
  );
  const body = (
    <box
      flexDirection="column"
      width={props.state.presentation === "fullscreen" ? "100%" : Math.max(1, props.state.width)}
      height="100%"
      flexShrink={0}
      borderStyle="single"
      borderColor={props.state.focus === "right" ? theme.color("borderAccent") : theme.color("borderMuted")}
      paddingLeft={1}
      paddingRight={1}
      onMouseUp={() => props.onFocus?.("right")}
    >
      {header}
      <box flexDirection="column" flexGrow={1} minHeight={0}>
        <Show when={props.state.kind === "terminal"} fallback={props.children ?? <text fg={theme.color("muted")}>面板内容</text>}>
          {props.terminal ?? <text fg={theme.color("muted")}>终端未连接</text>}
        </Show>
      </box>
    </box>
  );
  return (
    <Show when={props.state.kind !== "none"}>
      <Show when={props.state.presentation === "fullscreen"} fallback={
        <box flexDirection="row" flexShrink={0} height="100%">
          <box
            width={SEPARATOR_WIDTH}
            height="100%"
            flexShrink={0}
            onMouseDown={() => {
              const now = Date.now();
              const previous = lastClick();
              setLastClick(now);
              if (isDoubleClick(now, previous)) props.onResize?.(defaultPanelWidth(props.availableWidth));
            }}
            onMouseMove={(event) => {
              if (event.isDragging === true) {
                props.onResize?.(Math.max(1, props.availableWidth - event.x - SEPARATOR_WIDTH));
              }
            }}
          >
            <text fg={theme.color("borderMuted")}>││</text>
          </box>
          {body}
        </box>
      }>
        <box width="100%" height="100%">{body}</box>
      </Show>
    </Show>
  );
}
