import { For, Show } from "solid-js";
import { truncateToWidth } from "../display-width";
import type { FooterHint, WhichKeyEntry } from "../command-catalog";
import { useTheme } from "../theme-context";

export interface FooterHintsProps {
  readonly hints: readonly FooterHint[];
  readonly width: number;
}

export function hintLine(hints: readonly FooterHint[]): string {
  return hints
    .map((hint) => (hint.shortcuts.length > 0 ? hint.shortcuts[0] + " " + hint.label : hint.label))
    .join(" · ");
}

export function FooterHints(props: FooterHintsProps) {
  const theme = useTheme();
  return (
    <Show when={props.hints.length > 0}>
      <box height={1} flexShrink={0} paddingLeft={2} paddingRight={2}>
        <text fg={theme.color("dim")}>{truncateToWidth(hintLine(props.hints), Math.max(1, props.width - 4))}</text>
      </box>
    </Show>
  );
}

export interface WhichKeyProps {
  readonly prefix: string;
  readonly entries: readonly WhichKeyEntry[];
  readonly onKey?: (key: string) => void;
}

export function WhichKey(props: WhichKeyProps) {
  const theme = useTheme();
  return (
    <Show when={props.entries.length > 0}>
      <box
        flexDirection="column"
        position="absolute"
        bottom={2}
        left={2}
        zIndex={30}
        borderStyle="single"
        borderColor={theme.color("border")}
        width={40}
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={theme.color("mdHeading")}>{`${props.prefix} …`}</text>
        <For each={props.entries}>
          {(entry) => (
            <box height={1} onMouseUp={() => props.onKey?.(entry.key)}>
              <text fg={theme.color("text")}>{`${entry.key.padEnd(6)} ${entry.title}`}</text>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}
