import { createMemo, type JSX } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { clampWidth } from "./layout";

type DialogWidthKind = "compact" | "standard" | "wide";

const KIND_WIDTH: Readonly<Record<DialogWidthKind, number>> = {
  compact: 40,
  standard: 56,
  wide: 78,
};

interface DialogShellProps {
  readonly title: string;
  readonly hint?: string;
  readonly kind?: DialogWidthKind;
  readonly width?: number;
  readonly height?: number;
  readonly children: JSX.Element;
}

export function DialogShell(props: DialogShellProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = createMemo(() => {
    const desired = props.width ?? KIND_WIDTH[props.kind ?? "standard"];
    return Math.max(20, clampWidth(desired, dimensions().width));
  });
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width="100%"
      height="100%"
      alignItems="center"
      justifyContent="center"
    >
      <box
        flexDirection="column"
        border={true}
        borderColor={theme.color("borderAccent")}
        backgroundColor={theme.color("bgRaised")}
        title={props.title}
        bottomTitle={props.hint}
        width={width()}
        height={props.height}
      >
        {props.children}
      </box>
    </box>
  );
}
