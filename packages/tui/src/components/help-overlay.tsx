import { For, Show } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import type { HelpSection } from "../command-catalog";
import { DialogShell } from "./dialog-shell";
import { useTheme } from "../theme-context";

interface HelpOverlayProps {
  readonly sections: readonly HelpSection[];
  readonly editorKeys?: readonly string[];
  readonly onClose: () => void;
}

export function HelpOverlay(props: HelpOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const height = () => Math.max(6, dimensions().height - 2);
  return (
    <DialogShell title="快捷键" hint="Esc 关闭" kind="wide" height={height()}>
      <scrollbox flexGrow={1} paddingLeft={1} paddingRight={1}>
        <For each={props.sections}>
          {(section) => (
            <box flexDirection="column">
              <text fg={theme.color("mdHeading")}>{section.title}</text>
              <For each={section.entries}>
                {(entry) => (
                  <box flexDirection="row" height={1}>
                    <box flexGrow={1}>
                      <text fg={theme.color("text")}>{`  ${entry.title}`}</text>
                    </box>
                    <text fg={theme.color("muted")}>{entry.shortcuts.join(", ")}</text>
                  </box>
                )}
              </For>
            </box>
          )}
        </For>
        <Show when={props.editorKeys !== undefined && props.editorKeys.length > 0}>
          <box flexDirection="column">
            <text fg={theme.color("mdHeading")}>输入区</text>
            <For each={props.editorKeys}>{(line) => <text fg={theme.color("text")}>{`  ${line}`}</text>}</For>
          </box>
        </Show>
        <text fg={theme.color("muted")}>命令面板（Ctrl+P）列出全部命令；输入 / 查看斜杠命令。</text>
      </scrollbox>
    </DialogShell>
  );
}
