import type { Disposer } from "@zeta-agent/framework";
import type { ProcessLauncher } from "@zeta-agent/process";
import type { AgentEvent } from "../runtime/agent";
import type { AgentPlugin, PluginContribution, PluginToolParameter } from "./types";
import type { EvaluateLimits, PluginSource } from "./plugin-source";
import type { PluginSystemSandbox } from "./sandbox-support";

export interface SerializedMeta {
  readonly order?: number;
  readonly priority?: number;
  readonly dependsOn?: readonly string[];
  readonly replaceable?: boolean;
  readonly required?: boolean;
  readonly source?: string;
  readonly digest?: string;
}

export interface SerializedTool {
  readonly name: string;
  readonly description?: string;
  readonly parameters: readonly PluginToolParameter[];
  readonly handlerId: string;
}

export type SerializedContribution =
  | ({ readonly kind: "tool"; readonly tool: SerializedTool } & SerializedMeta)
  | ({ readonly kind: "hook"; readonly event: string; readonly handlerId: string } & SerializedMeta)
  | ({ readonly kind: "section"; readonly text: string } & SerializedMeta)
  | ({ readonly kind: "wrap"; readonly name: string; readonly handlerId: string } & SerializedMeta)
  | ({ readonly kind: "task"; readonly name: string; readonly handlerId: string } & SerializedMeta)
  | ({ readonly kind: "service"; readonly name: string; readonly value?: unknown } & SerializedMeta);

export interface InvokeResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
  /** 子进程终止不确定时按 T-12 对账语义返回；调用方不得普通重试。 */
  readonly reconciliation?: string;
}

export interface InvocationRequest {
  readonly plugin: string;
  readonly handlerId: string;
  readonly event: unknown;
  readonly trusted: boolean;
  readonly kind: string;
}

/** 宿主侧调用门禁：由集成方注入以复用 T-11 出站 / T-12 文件边界。 */
export interface InvocationGate {
  check(request: InvocationRequest): void | Promise<void>;
}

export interface CapabilityRecord {
  readonly kind: string;
  readonly name?: string;
  readonly event?: string;
  readonly handlerId?: string;
  readonly executionPath: "child-vm-ipc" | "host-data";
  readonly executableInHost: boolean;
  readonly reason: string;
}

/** 能力报告与实际执行路径一一对应，untrusted 不得伪装成宿主可执行或伪装成功。 */
export interface IsolationReport {
  readonly topLevelExecution: "child-vm";
  readonly digestVerified: true;
  readonly termination: "confirmed" | "unknown";
  readonly reconciliation?: string;
  readonly capabilities: readonly CapabilityRecord[];
  /** 系统级沙箱事实；无 seccomp/jail 时如实 unsupported，不伪装 active。 */
  readonly systemSandbox: PluginSystemSandbox;
}

export interface IsolatedPlugin extends AgentPlugin {
  readonly isolated: true;
  readonly digest: string;
  readonly report: IsolationReport;
  readonly closed: boolean;
  readonly installRegistered: boolean;
  /** install() 触发的子进程调用；供调用方等待对账，不改变 install(): Disposer 契约。 */
  readonly installPromise?: Promise<InvokeResult>;
  /** 受限代理：只能经 IPC 调用子进程 handler，且经过 InvocationGate。 */
  invoke(handlerId: string, event?: unknown, signal?: AbortSignal): Promise<InvokeResult>;
  /** 宿主集成点：注入复用 T-11 出站 / T-12 文件边界的调用门禁。 */
  setInvocationGate(gate: InvocationGate | undefined): void;
  /** 明确终止子进程；返回 T-12 风格对账状态。 */
  terminate(): Promise<{ termination: "confirmed" | "unknown"; reconciliation?: string }>;
}

// ---------------------------------------------------------------------------
// 子进程适配：可注入以便测试，默认使用 node:child_process.spawn（Windows 可用）。
// ---------------------------------------------------------------------------

export interface EvalChild {
  readonly pid?: number;
  readonly stdin: { write(data: string): void; end(): void };
  readonly stdout: AsyncIterable<string | Uint8Array>;
  readonly stderr?: AsyncIterable<string | Uint8Array> | null;
  readonly exited: Promise<number | null>;
  kill(): void;
}

export type EvalSpawn = (
  command: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv }
) => EvalChild;

export interface PluginProcessLauncher {
  spawn(
    command: string,
    args: readonly string[],
    options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv }
  ): EvalChild;
}

export interface ResultMessage {
  readonly t: "result";
  readonly ok: boolean;
  readonly code?: string;
  readonly error?: string;
  readonly name?: string;
  readonly contributions?: readonly SerializedContribution[];
  readonly installRegistered?: boolean;
  readonly handlerIds?: readonly string[];
  readonly digest?: string;
}

export interface InvokeMessage {
  readonly t: "invokeResult";
  readonly id: string;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}
