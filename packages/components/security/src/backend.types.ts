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

/**
 * 结构化操作能力状态：每个操作独立声明，未声明的操作按 unsupported 处理。
 * 平台/隔离层不支持时只允许 unsupported/degraded，不允许把宿主直执行声明成 active。
 */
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

/** 本地档位共用的能力声明：文件边界为 active，系统级隔离未接入，一律如实标记。 */
export const LOCAL_CAPABILITIES: Capabilities = Object.freeze({
  isolation: "unsupported",
  seccomp: "unsupported",
  fsConfinement: "active",
  auditSink: "unsupported",
  egressDefaultDeny: "unsupported",
});

/** 七类操作全部可执行；local-full 与受控录制后端共用，避免新增操作时多处漏改。 */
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
  /** 拒绝跟随符号链接/reparse point；默认 true，调用方不可关闭。 */
  readonly nofollow?: boolean;
  /** 以非阻塞方式打开 FIFO/设备，避免打开阶段挂死；默认 true。 */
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
  /** 单文件能力要求；缺省 file.write。validate-all 阶段逐文件校验。 */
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
  /** 工作目录被约束在 allowedDirectories 内（workspace confine）。 */
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fakeCredentials?: Readonly<Record<string, string>>;
  readonly maxOutputBytes?: number;
  /** CPU 时间上限（毫秒）；平台无法强制时必须如实降级，不能声明 active。 */
  readonly maxCpuMs?: number;
  /** 墙钟运行时间上限（毫秒）；超时走独立 AbortController 并取消整个进程树。 */
  readonly maxRuntimeMs?: number;
  /** 取消后等待进程树退出确认的宽限期；超时仍未确认返回 unknown/reconciliation。 */
  readonly terminationGraceMs?: number;
  /** 数据面 egress 绑定：无 allow 规则即默认拒绝。 */
  readonly egress?: { readonly policy: EgressPolicy; readonly target?: EgressTarget };
  readonly signal?: AbortSignal;
}

/** 进程树终止确认状态：unknown 必须交给上层对账，禁止当作普通失败重试。 */
export type TerminationState = "confirmed" | "unknown";

export interface ShellResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly terminated: boolean;
  readonly truncated: boolean;
  /** 默认 confirmed（自然退出）；取消/超时后未能确认则为 unknown。 */
  readonly termination?: TerminationState;
  /** 仅 termination=unknown 时出现，提示上层进入对账而不是重试。 */
  readonly reconciliation?: string;
}

export interface ProcessHandle {
  readonly pid: number | undefined;
  readonly exited: Promise<ShellResult>;
  /** 取消整个进程树（POSIX 进程组 / Windows taskkill /T）。 */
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

