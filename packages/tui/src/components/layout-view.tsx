import type { JSX } from "@opentui/solid";

interface ViewportLayoutProps {
  readonly transcript: JSX.Element;
  readonly dock: JSX.Element;
}

export function ViewportLayout(props: ViewportLayoutProps) {
  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexDirection="column" flexGrow={1}>
        {props.transcript}
      </box>
      <box flexDirection="column" flexShrink={0}>
        {props.dock}
      </box>
    </box>
  );
}
