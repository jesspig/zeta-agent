import { useTerminalDimensions } from "@opentui/solid";
import { For, Show, createSignal } from "solid-js";
import type { ApprovalUiChannel } from "./approval-ui";
import type { EditorHandle, PromptPart, ShellCommandFn, ShellRunResult, SubmitMode } from "./components/editor";
import { DialogShell } from "./components/dialog-shell";
import { atLeastWidth, truncateToWidth } from "./display-width";
import { abbreviateFooterPath, truncateWithGap } from "./components/footer";
import { Wordmark } from "./components/wordmark";
import type { TranscriptResources } from "./components/transcript";
import type { RuntimeMessage, RuntimeModelOption, TuiThemeName } from "./runtime-types";
import type { FileSearchFn } from "./candidates";
import type { EventSource } from "./signal";
import type { SlashCommand } from "./slash";
import type { SolidPlugin, ZetaNativeSlots } from "./slots-native";
import { useTheme } from "./theme-context";
import type { AgentUsageTelemetry } from "./telemetry-types";

export function messageLine(message: RuntimeMessage): string {
  return `${message.role}: ${String(message.content)}`;
}

/** 首页英雄区：自创块字标居中呈现，下方一行标题与最近一条启动期通知（连接状态）。 */
export function HomeHero(props: { readonly title: string; readonly notices?: readonly string[] }) {
  const theme = useTheme();
  const latestNotice = () => props.notices?.at(-1);
  return (
    <box flexGrow={1} alignItems="center" justifyContent="center">
      <Wordmark />
      <box height={1} />
      <text fg={theme.color("muted")}>{props.title}</text>
      <Show when={latestNotice() !== undefined}>
        <box height={1} />
        <text fg={theme.color("dim")}>{latestNotice()}</text>
      </Show>
    </box>
  );
}

/** 首页页脚行：左侧连接与模型标签、右侧版本标识；窄宽或低高时整行隐藏，右标识宽小于 64 时隐藏。 */
export function HomeFooterRow(props: { readonly label: string; readonly version: string }) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const [measuredWidth, setMeasuredWidth] = createSignal(0);
  const visible = () => dimensions().width >= 44 && dimensions().height >= 14;
  const boxWidth = () => measuredWidth() > 0 ? measuredWidth() : dimensions().width;
  const text = () =>
    truncateWithGap(
      abbreviateFooterPath(props.label),
      dimensions().width >= 64 ? props.version : "",
      // 扣除左右内边距（各 2 列），避免组装宽溢出容器换行。
      atLeastWidth(Math.max(10, boxWidth() - 4)),
    );
  return (
    <Show when={visible()} fallback={<box height={0} />}>
      <box
        width="100%"
        paddingLeft={2}
        paddingRight={2}
        flexShrink={0}
        onSizeChange={function (this: { readonly width: number }) {
          setMeasuredWidth(this.width);
        }}
      >
        <text fg={theme.color("muted")}>{text()}</text>
      </box>
    </Show>
  );
}

export interface ZetaFrameProps {
  readonly title: string;
  readonly lines: readonly string[];
}

export function ZetaFrame(props: ZetaFrameProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const width = () => atLeastWidth(dimensions().width);
  return (
    <box flexDirection="column" width="100%" height="100%">
      <text fg={theme.color("accent")}>{truncateToWidth(props.title, width(), "")}</text>
      <box height={1} />
      <scrollbox flexGrow={1} stickyScroll={true} stickyStart="bottom">
        <For each={props.lines}>{(line) => <text>{truncateToWidth(line, width(), "")}</text>}</For>
      </scrollbox>
    </box>
  );
}

const HELP_TEXT: readonly string[] = [
  "快捷键",
  "  Enter        提交（Shift+Enter 换行）",
  "  Alt+Enter    排队 follow-up（下一轮消费）",
  "  Ctrl+Shift+C 复制输入到系统剪贴板",
  "  Alt+Up       取回最早一条 follow-up",
  "  Esc          中止当前运行",
  "  Ctrl+C       清空输入",
  "  Ctrl+D       退出（输入为空时）",
  "  Ctrl+O       展开/折叠工具输出",
  "  Ctrl+T       展开/折叠思考内容",
  "  Ctrl+L       选择模型",
  "  Ctrl+P       下一个模型",
  "  Up/Down      浏览输入历史",
  "  Tab          补全斜杠命令",
  "  /            打开命令候选",
];

export function HelpOverlay(_props: { readonly onClose: () => void }) {
  const theme = useTheme();
  return (
    <DialogShell title="快捷键" hint="Esc 关闭" kind="wide">
      <For each={HELP_TEXT}>{(line) => <text fg={theme.color(line.startsWith("  ") ? "text" : "mdHeading")}>{line}</text>}</For>
    </DialogShell>
  );
}

export interface ZetaAppProps {
  readonly title: string;
  readonly messages: readonly RuntimeMessage[];
  readonly source?: EventSource;
  readonly onPush: (sink: (message: RuntimeMessage) => void) => void;
  readonly onSubmit?: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onSubmitError?: (error: unknown) => void;
  readonly onShellCommand?: ShellCommandFn;
  readonly onShellResult?: (command: string, result: ShellRunResult) => void;
  readonly onSubmitParts?: (parts: readonly PromptPart[], mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onAttachmentDegraded?: (count: number) => void;
  readonly onEditorHandle?: (handle: EditorHandle) => void;
  readonly onExit: () => void;
  readonly onAbort?: () => void;
  readonly commandList?: readonly { readonly id: string; readonly title: string }[];
  readonly commandCatalog?: readonly SlashCommand[];
  readonly onCommand?: (text: string) => boolean | void | Promise<boolean | void>;
  readonly plugins?: readonly SolidPlugin<ZetaNativeSlots>[];
  readonly cwd?: string;
  readonly model?: string;
  readonly models?: readonly string[];
  readonly onModelChange?: (model: string) => void;
  readonly provider?: string;
  readonly resources?: TranscriptResources;
  /** 文件补全搜索（IF-05）；缺省时 @ 菜单为空态。 */
  readonly fileSearch?: FileSearchFn;
  readonly theme?: TuiThemeName;
  /** 连接回调：宿主设置连接并异步拉取模型列表。 */
  readonly onConnect?: (url: string, key: string) => void;
  /** 连接对话框初始值（环境变量兜底）。 */
  readonly connection?: { readonly url?: string; readonly key?: string };
  /** 当前可选模型选项（宿主异步刷新后经 handle.setModelOptions 更新）。 */
  readonly modelList?: readonly RuntimeModelOption[];
  /** 当前模型（宿主异步更新）。 */
  readonly currentModel?: string;
  /** 当前思考强度档位。 */
  readonly reasoningEffort?: string;
  /** 思考强度变更回调。 */
  readonly onEffortChange?: (effort: string) => void;
  /** /new：宿主执行真实会话替换（清空历史并隔离在途事件）。 */
  readonly onNewSession?: () => void | Promise<void>;
  /** 真实遥测：token/成本来自 usage 事件，分支/会话由宿主提供。 */
  readonly telemetry?: AgentUsageTelemetry;
  /** user/app/TUI 三层自定义键位。 */
  readonly keyBindings?: readonly import("./keymap").KeyBinding[];
  /** 与 headless/RPC 共享的审批 UI 通道。 */
  readonly approvalUi?: ApprovalUiChannel;
}
