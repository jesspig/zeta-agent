import { Show } from "solid-js";
import { useTheme } from "../theme-context";
import { toastMaxWidth, type ToastEntry, type ToastSnapshot } from "../toast";

export interface ToastViewProps {
  readonly snapshot: ToastSnapshot;
  readonly terminalWidth: number;
  readonly hovered?: boolean;
  readonly onHover?: (entering: boolean) => void;
  readonly onClick?: () => void;
}

/**
 * 右上角短暂提示视图：距顶 1 行、距右 2 列，最大宽度 60 列或终端宽度减 6。
 * 标题加粗独占一行；无标题时正文与动作提示同一行。
 */
export function ToastView(props: ToastViewProps) {
  const theme = useTheme();
  const entry = () => props.snapshot.current;
  const width = () => toastMaxWidth(props.terminalWidth);
  const accent = () => {
    switch (entry()?.kind) {
      case "success":
        return theme.color("success");
      case "warning":
        return theme.color("warning");
      case "error":
        return theme.color("error");
      default:
        return theme.color("info");
    }
  };
  const actionHint = () => {
    const action = entry()?.action;
    return action === undefined ? "×" : "› " + action.name;
  };
  return (
    <Show when={entry()}>
      {(toast: () => ToastEntry) => (
        <box
          position="absolute"
          top={1}
          right={2}
          width={width()}
          zIndex={50}
          flexDirection="column"
          borderStyle="rounded"
          borderColor={accent()}
          backgroundColor={theme.color("bgRaised")}
          paddingLeft={1}
          paddingRight={1}
          onMouseOver={() => props.onHover?.(true)}
          onMouseOut={() => props.onHover?.(false)}
          onMouseUp={() => props.onClick?.()}
        >
          <Show when={toast().title}>
            {(title: () => string) => (
              <text fg={accent()}>
                <span style={{ bold: true }}>{title()}</span>
              </text>
            )}
          </Show>
          <Show
            when={toast().title !== undefined}
            fallback={
              <box flexDirection="row" justifyContent="space-between">
                <text fg={theme.color("text")}>{toast().message}</text>
                <text fg={theme.color("muted")}>
                  <span style={{ bold: props.hovered === true }}>{actionHint()}</span>
                </text>
              </box>
            }
          >
            <text fg={theme.color("text")}>{toast().message}</text>
            <text fg={theme.color("muted")}>
              <span style={{ bold: props.hovered === true }}>{actionHint()}</span>
            </text>
          </Show>
          <Show when={props.snapshot.queue.length > 0}>
            <text fg={theme.color("muted")}>另有 {props.snapshot.queue.length} 条</text>
          </Show>
        </box>
      )}
    </Show>
  );
}
