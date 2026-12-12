import { For, Show } from "solid-js";
import { truncateToWidth } from "../display-width";
import type { SidebarContent, SidebarLayout } from "../sidebar";
import { useTheme } from "../theme-context";

export interface SidebarProps {
  readonly layout: SidebarLayout;
  readonly content: SidebarContent;
  readonly onClose?: () => void;
  readonly onToggleSection?: (id: string) => void;
  readonly onConnect?: () => void;
  readonly onOpenDirectory?: () => void;
}

export function Sidebar(props: SidebarProps) {
  const theme = useTheme();
  const width = () => Math.max(1, props.layout.width);
  const body = (
    <box
      flexDirection="column"
      width={width()}
      height="100%"
      flexShrink={0}
      borderStyle={props.layout.overlay ? "single" : undefined}
      borderColor={theme.color("borderMuted")}
      paddingLeft={1}
      paddingRight={1}
    >
      <box height={1}>
        <text fg={theme.color("accent")}>{truncateToWidth(props.content.title.label, width() - 2)}</text>
      </box>
      <For each={props.content.sections}>
        {(section) => (
          <box flexDirection="column" onMouseUp={() => props.onToggleSection?.(section.id)}>
            <text fg={theme.color("mdHeading")}>
              {truncateToWidth((section.collapsed ? "▸ " : "▾ ") + section.summary, width() - 2)}
            </text>
            <Show when={!section.collapsed}>
              <For each={section.items}>
                {(item) => <text fg={theme.color("muted")}>{truncateToWidth("  " + item, width() - 2)}</text>}
              </For>
            </Show>
          </box>
        )}
      </For>
      <Show when={props.content.intro !== undefined}>
        <box height={1} onMouseUp={() => props.onConnect?.()}>
          <text fg={theme.color("info")}>{truncateToWidth("› " + (props.content.intro ?? ""), width() - 2)}</text>
        </box>
      </Show>
      <box flexGrow={1} />
      <For each={props.content.footer}>
        {(item) => (
          <box height={1} onMouseUp={item.id === "cwd" ? () => props.onOpenDirectory?.() : undefined}>
            <text fg={theme.color("dim")}>{truncateToWidth(item.label, width() - 2)}</text>
          </box>
        )}
      </For>
    </box>
  );
  return (
    <Show when={props.layout.presentation !== "hidden"}>
      <Show when={props.layout.presentation === "drawer"} fallback={body}>
        <box position="absolute" top={0} left={0} width="100%" height="100%" zIndex={20} flexDirection="row">
          {body}
          <box
            flexGrow={1}
            height="100%"
            onMouseUp={() => props.onClose?.()}
            borderStyle="single"
            borderColor={theme.color("borderMuted")}
          />
        </box>
      </Show>
    </Show>
  );
}
