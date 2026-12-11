import type { Disposer } from "@zeta-agent/cordis/types";
import type { EgressPolicy, EgressTarget } from "./egress";

export type LayerState = "active" | "degraded" | "unsupported" | "disabled";

export interface Capabilities {
  isolation: LayerState;
  seccomp: LayerState;
  fsConfinement: LayerState;
  auditSink: LayerState;
  egressDefaultDeny: LayerState;
}

export interface Command {
  readonly argv: readonly string[];
}

export interface RunOptions {
  readonly realm?: string;
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly isolated: string | null;
}

export interface ExecutionBackend {
  readonly name: string;
  capabilities(): Capabilities;
  run(command: Command, options?: RunOptions): Promise<RunResult>;
  readonly dispose: Disposer;
}

export type OperationName =
  | "file.read"
  | "file.list"
  | "file.write"
  | "file.applyPatch"
  | "shell.start"
  | "session.open"
  | "cleanup";

export const OperationNames: readonly OperationName[] = Object.freeze([
  "file.read",
  "file.list",
  "file.write",
  "file.applyPatch",
  "shell.start",
  "session.open",
  "cleanup",
]);

export interface OperationCapabilityReport {
  readonly operations: Readonly<Partial<Record<OperationName, LayerState>>>;
}

export const LOCAL_CAPABILITIES: Capabilities = Object.freeze({
  isolation: "unsupported",
  seccomp: "unsupported",
  fsConfinement: "active",
  auditSink: "unsupported",
  egressDefaultDeny: "unsupported",
});

export const ALL_ACTIVE_OPERATIONS: OperationCapabilityReport = Object.freeze({
  operations: Object.freeze({
    "file.read": "active",
    "file.list": "active",
    "file.write": "active",
    "file.applyPatch": "active",
    "shell.start": "active",
    "session.open": "active",
    cleanup: "active",
  }),
});

export interface FileStatSnapshot {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
}

export interface ExpectedStat {
  readonly dev?: number;
  readonly ino?: number;
  readonly size?: number;
  readonly mtimeMs?: number;
}

export interface OpenOptions {
  readonly nofollow?: boolean;
  readonly nonblock?: boolean;
  readonly expected?: ExpectedStat;
}

export interface OpenedFile {
  readonly path: string;
  readonly stat: FileStatSnapshot;
  readText(): Promise<{ readonly content: string; readonly stat: FileStatSnapshot }>;
  close(): Promise<void>;
}

export interface ListEntry {
  readonly name: string;
  readonly type: "file" | "directory" | "symlink" | "other";
}

export interface BackendEvidence {
  readonly backend: string;
  readonly operation: OperationName;
  readonly target?: string;
  readonly at: number;
  readonly ok: boolean;
}

export type StructuredResult<T> =
  | { readonly ok: true; readonly value: T; readonly evidence: BackendEvidence }
  | { readonly ok: false; readonly error: string; readonly code: string; readonly evidence: BackendEvidence };

export interface FilePatch {
  readonly path: string;
  readonly from: string;
  readonly to: string;
  readonly expected?: ExpectedStat;
  readonly capability?: OperationName;
}

export interface ApplyPatchOptions {
  readonly dryRun?: boolean;
  readonly operation?: OperationName;
}

export interface PatchChange {
  readonly path: string;
  readonly replacements: number;
  readonly bytes: number;
  readonly before: FileStatSnapshot;
  readonly after: FileStatSnapshot;
}

export interface ApplyPatchResult {
  readonly applied: readonly string[];
  readonly rolledBack: readonly string[];
  readonly dryRun: boolean;
  readonly changes: readonly PatchChange[];
}

export interface StructuredFileBackend {
  open(path: string, options?: OpenOptions): Promise<StructuredResult<OpenedFile>>;
  read(path: string, options?: OpenOptions): Promise<StructuredResult<{ readonly content: string; readonly stat: FileStatSnapshot }>>;
  list(path: string): Promise<StructuredResult<{ readonly entries: readonly ListEntry[]; readonly stat: FileStatSnapshot }>>;
  write(path: string, content: string, options?: OpenOptions): Promise<StructuredResult<{ readonly bytes: number; readonly stat: FileStatSnapshot }>>;
  applyPatch(patches: readonly FilePatch[], options?: ApplyPatchOptions): Promise<StructuredResult<ApplyPatchResult>>;
}

export interface ShellRequest {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fakeCredentials?: Readonly<Record<string, string>>;
  readonly maxOutputBytes?: number;
  readonly maxCpuMs?: number;
  readonly maxRuntimeMs?: number;
  readonly terminationGraceMs?: number;
  readonly egress?: { readonly policy: EgressPolicy; readonly target?: EgressTarget };
  readonly signal?: AbortSignal;
}

export type TerminationState = "confirmed" | "unknown";

export interface ShellResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly terminated: boolean;
  readonly truncated: boolean;
  readonly termination?: TerminationState;
  readonly reconciliation?: string;
}

export interface ProcessHandle {
  readonly pid: number | undefined;
  readonly exited: Promise<ShellResult>;
  cancel(): Promise<void>;
}

export interface StructuredShellBackend {
  start(request: ShellRequest): Promise<StructuredResult<ProcessHandle>>;
}

export interface StructuredExecutionBackend extends ExecutionBackend {
  readonly operations: OperationCapabilityReport;
  readonly file: StructuredFileBackend;
  readonly shell: StructuredShellBackend;
  evidence(): readonly BackendEvidence[];
}

