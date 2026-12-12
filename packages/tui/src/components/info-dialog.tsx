/**
 * 信息对话框：只读的「服务状态 / 调试信息」视图。
 *
 * - 每行是「标签 + 值」，值来自运行时真实状态，不伪造；
 * - Esc、回车都关闭；按键在此消费，避免落到被暂停的输入区。
 */
import { For } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { DialogShell } from "./dialog-shell";
import { useTheme } from "../theme-context";

export interface InfoLine {
  readonly label: string;
  readonly value: string;
}

export interface InfoDialogProps {
  readonly title: string;
  readonly lines: readonly InfoLine[];
  readonly onClose: () => void;
}

export function InfoDialog(props: InfoDialogProps) {
  const theme = useTheme();
  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name !== "escape" && key.name !== "return" && key.name !== "enter") return;
    key.preventDefault();
    key.stopPropagation();
    props.onClose();
  });
  return (
    <DialogShell title={props.title} size="medium" onClose={props.onClose}>
      <scrollbox flexGrow={1}>
        <For each={props.lines}>
          {(line) => (
            <box flexDirection="row">
              <text fg={theme.color("muted")}>{line.label}</text>
              <text fg={theme.color("text")}>{line.value}</text>
            </box>
          )}
        </For>
      </scrollbox>
    </DialogShell>
  );
}