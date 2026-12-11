import type { RuntimeProtocol } from "@zeta-agent/agent";
import type { RendererBackend } from "./backend";
import type { ApprovalUiChannel } from "./approval-ui";
import type { KeyBinding } from "./keymap";
import type { AgentSignals, EventSource } from "./signal";
import type { SolidPlugin } from "./slots-native";
import type { ZetaNativeSlots } from "./slots-native";
import type { SlashCommand } from "./slash";
import type { ShellCommandFn, ShellRunResult, SubmitMode } from "./components/editor";

export type { ShellCommandFn, ShellRunResult };
import type { AgentUsageTelemetry } from "./telemetry-types";
import type { FileSearchFn } from "./candidates";
import type { PromptPart } from "./components/editor";

export type { FileCandidate, FileSearchFn } from "./candidates";
export type { PromptPart };

export interface RuntimeMessage {
  readonly role: string;
  readonly content: unknown;
  /** 通知产生时的时间线条目数；界面据此把通知插回当时位置，缺省追加末尾。 */
  readonly atEntryIndex?: number;
  /** 首页阶段（首条消息前）产生的通知；进入会话页后不再进入对话记录，避免把启动期状态误读为当前状态。 */
  readonly homePhase?: boolean;
}

type CommandHandler = (command: string) => boolean | void | Promise<boolean | void>;
export type TuiThemeName = "system" | "dark" | "light";

/** 模型选项：分列元数据供多列对齐展示。 */
export interface RuntimeModelOption {
  readonly value: string;
  readonly name?: string;
  readonly context?: string;
  readonly price?: string;
  readonly effort?: readonly string[];
  readonly reasoning?: boolean;
  readonly vision?: boolean;
  readonly group?: string;
  /** 兼容旧调用：单行描述。 */
  readonly label?: string;
  readonly description?: string;
}

export interface RuntimeResources {
  readonly models?: readonly string[];
  readonly prompts?: readonly string[];
  readonly extensions?: readonly string[];
  readonly skills?: readonly string[];
}

export interface RuntimeTuiOptions {
  readonly title?: string;
  readonly messages?: readonly RuntimeMessage[];
  readonly onSubmit?: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onSubmitError?: (error: unknown) => void;
  readonly onExit?: () => void;
  /** Esc：中止当前运行。 */
  readonly onAbort?: () => void;
  readonly source?: EventSource;
  /** Shell 模式执行回调（IF-06）；缺省时由 CLI 默认实现接管，测试可注入桩。 */
  readonly onShellCommand?: ShellCommandFn;
  /** Shell 结果回显回调；缺省时由界面以通知条目呈现执行结果。 */
  readonly onShellResult?: (command: string, result: ShellRunResult) => void;
  /** 部件提交回调（IF-07）；缺省时附件降级为文本引用（通道不支持原生识图期间的默认路径）。 */
  readonly onSubmitParts?: (parts: readonly PromptPart[], mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onAttachmentDegraded?: (count: number) => void;
  /** 非本地命令的兜底处理（以 "/" 开头）。 */
  readonly commands?: CommandHandler;
  /** 本地命令未命中时的处理器。 */
  readonly onCommand?: (text: string) => boolean | void | Promise<boolean | void>;
  readonly commandList?: readonly { readonly id: string; readonly title: string }[];
  /** 斜杠命令候选来源。 */
  readonly commandCatalog?: readonly SlashCommand[];
  readonly plugins?: readonly SolidPlugin<ZetaNativeSlots>[];
  readonly theme?: TuiThemeName;
  readonly mode?: "regular" | "fullscreen";
  /** 工作目录：工具路径折叠与 footer 展示。 */
  readonly cwd?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly models?: readonly string[];
  /** 选择模型后回调（宿主据此切换实际 streamFn）。 */
  readonly onModelChange?: (model: string) => void;
  /** 连接对话框提交回调（宿主设置连接并拉取模型）。 */
  readonly onConnect?: (url: string, key: string) => void;
  /** 连接对话框初始值（环境变量兜底）。 */
  readonly connection?: { readonly url?: string; readonly key?: string };
  /** 思考强度档位与变更回调。 */
  readonly reasoningEffort?: string;
  readonly onEffortChange?: (effort: string) => void;
  /** /new：宿主执行真实会话替换；未提供时保持旧的纯视图行为。 */
  readonly onNewSession?: () => void | Promise<void>;
  readonly resources?: RuntimeResources;
  /** 文件补全搜索（IF-05）；缺省时 @ 菜单为空态。 */
  readonly fileSearch?: FileSearchFn;
  /** 真实遥测（token/成本/分支/会话）：运行时从事件源补齐 token，再交给 footer。 */
  readonly telemetry?: AgentUsageTelemetry;
  /** 注入可替换渲染后端：注入后由它接管终端输入/尺寸/剪贴板，不再创建默认原生渲染器。 */
  readonly backend?: RendererBackend;
  /** 与 headless/RPC 共享的统一控制协议；键盘动作投影为 control 帧。 */
  readonly protocol?: RuntimeProtocol;
  /** user/app/TUI 三层自定义键位；同层同键冲突显式报错。 */
  readonly keyBindings?: readonly KeyBinding[];
  /** TUI 审批 UI 通道；与 agent 的 ApprovalChannel/broker 同一路径。 */
  readonly approvalUi?: ApprovalUiChannel;
  /** 开启 Debug HUD：帧中输出 event-loop/cpu/rss/p99 指标。 */
  readonly debugHud?: { readonly contextLimit?: number };
}

export interface RuntimeTuiHandle {
  appendMessage(message: RuntimeMessage): void;
  /** 异步刷新可选模型 id 列表（如拉取 /v1/models 成功后）。 */
  setModels(models: readonly string[]): void;
  /** 异步刷新带元数据的模型选项。 */
  setModelOptions(options: readonly RuntimeModelOption[]): void;
  /** 异步更新当前模型显示。 */
  setModel(model: string): void;
  /** 响应式热更新三层键位；native/custom backend 共用。 */
  setKeyBindings?(bindings: readonly KeyBinding[]): void;
  readonly restoreDraft?: (text: string) => void;
  waitForExit(): Promise<void>;
  destroy(): Promise<void>;
  getSignals(): AgentSignals | undefined;
  /** 注入 backend 时暴露审批 UI 状态，宿主可将其绑定到自有 UI 层。 */
  readonly approvalUi?: ApprovalUiChannel;
}
