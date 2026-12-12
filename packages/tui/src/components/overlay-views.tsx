/**
 * 覆盖层视图：启动加载、重连、迁移、主题错误、更新通知、更新对话框与版本高亮。
 *
 * - 只有对话框类（更新对话框、版本高亮）走对话框栈并暂停底层交互；
 * - 重连与迁移是全屏/角落覆盖层，不经对话框栈，也不触发焦点恢复；
 * - 启动加载在底部居中、距底 1 行，不夺取焦点；
 * - 主题错误与更新通知是非阻塞提示，点击可关闭或查看。
 */
import { For, Show } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { Loader } from "./loader";
import { DialogShell, type DialogButton } from "./dialog-shell";
import type { UpdateStatus } from "../overlay-routing";

interface StartupLoadingOverlayProps {
  readonly label?: string;
  readonly animations?: boolean;
}

export function StartupLoadingOverlay(props: StartupLoadingOverlayProps) {
  return (
    <box position="absolute" left={0} bottom={1} width="100%" alignItems="center" zIndex={60}>
      <Loader label={props.label ?? "正在启动…"} animations={props.animations} />
    </box>
  );
}

interface ReconnectOverlayProps {
  readonly message?: string;
  readonly animations?: boolean;
}

export function ReconnectOverlay(props: ReconnectOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = () => Math.max(24, Math.min(52, dimensions().width - 4));
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width="100%"
      height="100%"
      alignItems="center"
      justifyContent="center"
      zIndex={55}
    >
      <box position="absolute" left={0} top={0} width="100%" height="100%" backgroundColor="#000000" opacity={0.55} />
      <box
        border={true}
        borderColor={theme.color("borderAccent")}
        backgroundColor={theme.color("bgRaised")}
        flexDirection="column"
        width={width()}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        gap={1}
      >
        <Loader label={props.message ?? "连接已断开，正在重连…"} animations={props.animations} />
        <text fg={theme.color("muted")}>恢复后回到原界面，路由保持不变。</text>
      </box>
    </box>
  );
}

interface MigrationOverlayProps {
  readonly label?: string;
  readonly completed?: number;
  readonly total?: number;
  readonly animations?: boolean;
  /** 与其他通知叠加时的起始行；默认距顶 1 行。 */
  readonly top?: number;
}

export function MigrationOverlay(props: MigrationOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = () => Math.max(18, Math.min(34, dimensions().width - 4));
  const count = () =>
    props.total === undefined ? String(props.completed ?? 0) : `${props.completed ?? 0}/${props.total}`;
  return (
    <box
      position="absolute"
      top={props.top ?? 1}
      right={2}
      width={width()}
      zIndex={58}
      border={true}
      borderColor={theme.color("borderAccent")}
      backgroundColor={theme.color("bgRaised")}
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
    >
      <text fg={theme.color("text")}>{props.label ?? "正在迁移数据"}</text>
      <box flexDirection="row" justifyContent="space-between">
        <Loader animations={props.animations} />
        <text fg={theme.color("muted")}>{count()}</text>
      </box>
    </box>
  );
}

interface ThemeErrorOverlayProps {
  readonly themeName: string;
  readonly message: string;
  readonly onDismiss?: () => void;
  readonly top?: number;
}

export function ThemeErrorOverlay(props: ThemeErrorOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = () => Math.max(20, Math.min(60, dimensions().width - 6));
  return (
    <box
      position="absolute"
      top={props.top ?? 1}
      right={2}
      width={width()}
      zIndex={59}
      border={true}
      borderColor={theme.color("error")}
      backgroundColor={theme.color("bgRaised")}
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      onMouseUp={() => props.onDismiss?.()}
    >
      <text fg={theme.color("error")}>
        <span style={{ bold: true }}>主题加载失败：{props.themeName}</span>
      </text>
      <text fg={theme.color("text")}>{props.message}</text>
    </box>
  );
}

interface UpdateNotificationOverlayProps {
  readonly version: string;
  readonly onView?: () => void;
  readonly onDismiss?: () => void;
  readonly top?: number;
}

export function UpdateNotificationOverlay(props: UpdateNotificationOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = () => Math.max(24, Math.min(60, dimensions().width - 6));
  return (
    <box
      position="absolute"
      top={props.top ?? 1}
      right={2}
      width={width()}
      zIndex={57}
      border={true}
      borderColor={theme.color("info")}
      backgroundColor={theme.color("bgRaised")}
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
    >
      <text fg={theme.color("text")}>{props.version.length > 0 ? `新版本 ${props.version} 可用` : "有新版本可用"}</text>
      <box flexDirection="row" justifyContent="space-between">
        <box onMouseUp={() => props.onView?.()}>
          <text fg={theme.color("muted")}>› 查看更新</text>
        </box>
        <box onMouseUp={() => props.onDismiss?.()}>
          <text fg={theme.color("muted")}>×</text>
        </box>
      </box>
    </box>
  );
}

const UPDATE_STATUS_TEXT: Readonly<Record<UpdateStatus, string>> = Object.freeze({
  checking: "正在检查更新…",
  available: "发现新版本，可立即安装。",
  installing: "正在安装更新…",
  installed: "更新已安装，重启后生效。",
  latest: "已是最新版本。",
  unavailable: "当前环境不支持自动更新。",
  failed: "更新失败。",
});

interface UpdateDialogOverlayProps {
  readonly status: UpdateStatus;
  readonly version?: string;
  readonly error?: string;
  readonly onClose: () => void;
  readonly onInstall?: () => void;
  readonly onRestart?: () => void;
}

export function UpdateDialogOverlay(props: UpdateDialogOverlayProps) {
  const theme = useTheme();
  useKeyboard((key) => {
    if (key.eventType === "release" || key.name !== "escape") return;
    key.preventDefault();
    key.stopPropagation();
    props.onClose();
  });
  const buttons = (): readonly DialogButton[] => {
    switch (props.status) {
      case "available":
        return [
          ...(props.onInstall === undefined ? [] : [{ id: "install", label: "安装" }]),
          { id: "later", label: "稍后" },
        ];
      case "installed":
        return [
          ...(props.onRestart === undefined ? [] : [{ id: "restart", label: "重启" }]),
          { id: "later", label: "稍后" },
        ];
      case "installing":
        return [{ id: "install", label: "安装中…", disabled: true }];
      case "checking":
        return [{ id: "cancel", label: "取消" }];
      default:
        return [{ id: "ok", label: "确定" }];
    }
  };
  const runButton = (button: DialogButton): void => {
    if (button.id === "install") props.onInstall?.();
    else if (button.id === "restart") props.onRestart?.();
    else props.onClose();
  };
  return (
    <DialogShell
      title={props.version === undefined ? "更新" : `更新 ${props.version}`}
      size="medium"
      defaultButton="last"
      buttons={buttons()}
      onButton={runButton}
      onClose={props.onClose}
    >
      <text fg={theme.color("text")}>{UPDATE_STATUS_TEXT[props.status]}</text>
      <Show when={props.status === "failed" && props.error !== undefined}>
        <text fg={theme.color("error")}>{props.error}</text>
      </Show>
    </DialogShell>
  );
}

interface VersionHighlightOverlayProps {
  readonly version: string;
  readonly highlights?: readonly string[];
  readonly onClose: () => void;
}

export function VersionHighlightOverlay(props: VersionHighlightOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const height = () => Math.max(8, dimensions().height - 4);
  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name !== "return" && key.name !== "enter" && key.name !== "escape") return;
    key.preventDefault();
    key.stopPropagation();
    props.onClose();
  });
  return (
    <DialogShell
      title={props.version.length > 0 ? `版本 ${props.version} 更新内容` : "更新内容"}
      hint="Enter/Esc 关闭"
      size="large"
      height={height()}
      centered={true}
      onClose={props.onClose}
    >
      <scrollbox flexGrow={1}>
        <For each={props.highlights ?? []}>{(line) => <text fg={theme.color("text")}>{line}</text>}</For>
      </scrollbox>
    </DialogShell>
  );
}
