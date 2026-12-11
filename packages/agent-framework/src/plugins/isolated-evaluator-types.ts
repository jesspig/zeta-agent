import type { AgentPlugin, PluginToolParameter } from "./types";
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
  readonly reconciliation?: string;
}

export interface InvocationRequest {
  readonly plugin: string;
  readonly handlerId: string;
  readonly event: unknown;
  readonly trusted: boolean;
  readonly kind: string;
}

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

export interface IsolationReport {
  readonly topLevelExecution: "child-vm";
  readonly digestVerified: true;
  readonly termination: "confirmed" | "unknown";
  readonly reconciliation?: string;
  readonly capabilities: readonly CapabilityRecord[];
  readonly systemSandbox: PluginSystemSandbox;
}

export interface IsolatedPlugin extends AgentPlugin {
  readonly isolated: true;
  readonly digest: string;
  readonly report: IsolationReport;
  readonly closed: boolean;
  readonly installRegistered: boolean;
  readonly installPromise?: Promise<InvokeResult>;
  invoke(handlerId: string, event?: unknown, signal?: AbortSignal): Promise<InvokeResult>;
  setInvocationGate(gate: InvocationGate | undefined): void;
  terminate(): Promise<{ termination: "confirmed" | "unknown"; reconciliation?: string }>;
}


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
