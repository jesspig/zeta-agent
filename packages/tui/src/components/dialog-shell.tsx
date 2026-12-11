import { createMemo, type JSX } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { clampWidth } from "./layout";

export type DialogWidthKind = "compact" | "standard" | "wide";

const KIND_WIDTH: Readonly<Record<DialogWidthKind, number>> = {
  compact: 40,
  standard: 56,
  wide: 78,
};

export interface DialogShellProps {
  readonly title: string;
  readonly hint?: string;
  /** 宽度档位；与显式 width 同时给出时显式 width 优先（仍钳制到终端宽）。 */
  readonly kind?: DialogWidthKind;
  readonly width?: number;
  readonly height?: number;
  readonly children: JSX.Element;
}

/**
 * 统一对话框壳：全屏居中容器 + 边框盒（抬升背景、强调边框、边框标题与页脚提示）。
 * 显式 width 优先于档位缺省宽，两者都经 clampWidth 钳制并保底 20 列。
 */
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
