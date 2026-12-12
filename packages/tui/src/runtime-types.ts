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
  readonly atEntryIndex?: number;
  readonly homePhase?: boolean;
}

type CommandHandler = (command: string) => boolean | void | Promise<boolean | void>;
export type TuiThemeName = "system" | "dark" | "light";

export interface RuntimeModelOption {
  readonly value: string;
  readonly name?: string;
  readonly context?: string;
  readonly price?: string;
  readonly effort?: readonly string[];
  readonly reasoning?: boolean;
  readonly vision?: boolean;
  readonly group?: string;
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
  readonly onAbort?: () => void;
  readonly source?: EventSource;
  readonly onShellCommand?: ShellCommandFn;
  readonly onShellResult?: (command: string, result: ShellRunResult) => void;
  readonly onSubmitParts?: (parts: readonly PromptPart[], mode: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly onAttachmentDegraded?: (count: number) => void;
  readonly commands?: CommandHandler;
  readonly onCommand?: (text: string) => boolean | void | Promise<boolean | void>;
  readonly commandList?: readonly { readonly id: string; readonly title: string }[];
  readonly commandCatalog?: readonly SlashCommand[];
  readonly plugins?: readonly SolidPlugin<ZetaNativeSlots>[];
  readonly theme?: TuiThemeName;
  readonly mode?: "regular" | "fullscreen";
  readonly cwd?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly models?: readonly string[];
  readonly onModelChange?: (model: string) => void;
  readonly onConnect?: (url: string, key: string) => void;
  readonly connection?: { readonly url?: string; readonly key?: string };
  readonly reasoningEffort?: string;
  readonly onEffortChange?: (effort: string) => void;
  readonly onNewSession?: () => void | Promise<void>;
  readonly resources?: RuntimeResources;
  readonly fileSearch?: FileSearchFn;
  readonly telemetry?: AgentUsageTelemetry;
  readonly backend?: RendererBackend;
  readonly protocol?: RuntimeProtocol;
  readonly keyBindings?: readonly KeyBinding[];
  readonly keymapConfig?: import("./keymap-config").KeymapConfig;
  /** 通知与声音设置；缺省为桌面通知关闭、声音关闭。 */
  readonly notifications?: Partial<import("./notify").NotifySettings>;
  readonly terminalSession?: import("./components/terminal-view").TerminalSession;
  readonly approvalUi?: ApprovalUiChannel;
  readonly debugHud?: { readonly contextLimit?: number };
}

export interface RuntimeTuiHandle {
  appendMessage(message: RuntimeMessage): void;
  setModels(models: readonly string[]): void;
  setModelOptions(options: readonly RuntimeModelOption[]): void;
  setModel(model: string): void;
  setKeyBindings?(bindings: readonly KeyBinding[]): void;
  readonly restoreDraft?: (text: string) => void;
  waitForExit(): Promise<void>;
  destroy(): Promise<void>;
  getSignals(): AgentSignals | undefined;
  readonly approvalUi?: ApprovalUiChannel;
}
