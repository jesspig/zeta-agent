import type { JSX } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { abbreviateFooterPath } from "./footer";

interface SessionSidebarProps {
  readonly title: string;
  readonly content: JSX.Element;
  readonly footer: JSX.Element;
}

/** 会话侧边栏外框：宽 42 列、抬升背景与左侧边框，标题行恒显，内容与页脚由槽位注入。 */
export function SessionSidebar(props: SessionSidebarProps) {
  const theme = useTheme();
  return (
    <box
      width={42}
      flexShrink={0}
      flexDirection="column"
      backgroundColor={theme.color("bgRaised")}
      border={["left"]}
      borderColor={theme.color("borderMuted")}
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
    >
      <text fg={theme.color("accent")}>{props.title}</text>
      <box height={1} />
      {props.content}
      <box flexGrow={1} />
      {props.footer}
    </box>
  );
}

interface SidebarRowsProps {
  readonly modelLabel: string | undefined;
  readonly provider: string | undefined;
  readonly cwd: string | undefined;
  readonly messageCount: number;
}

/** 侧边栏默认信息行：模型、提供方、目录与消息条数。 */
export function SidebarRows(props: SidebarRowsProps) {
  const theme = useTheme();
  return (
    <box flexDirection="column">
      <text fg={theme.color("muted")}>模型</text>
      <text>{props.modelLabel ?? "未指定"}</text>
      <box height={1} />
      <text fg={theme.color("muted")}>提供方</text>
      <text>{props.provider ?? "本地"}</text>
      <box height={1} />
      <text fg={theme.color("muted")}>目录</text>
      <text>{abbreviateFooterPath(props.cwd ?? "~")}</text>
      <box height={1} />
      <text fg={theme.color("muted")}>消息条数</text>
      <text>{String(props.messageCount)}</text>
    </box>
  );
}
