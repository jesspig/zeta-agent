import type { Disposer } from "@zeta-agent/cordis/types";
import { isAbsolute as isAbsoluteLike, relative as relativeLike, resolve as resolveLike } from "node:path";
import type { EgressPolicy, EgressTarget } from "./egress";
import { isEgressAllowed } from "./egress";
import type { LayerState, Capabilities, Command, RunOptions, RunResult, ExecutionBackend, OperationName, OperationCapabilityReport, FileStatSnapshot, ExpectedStat, OpenOptions, OpenedFile, ListEntry, BackendEvidence, StructuredResult, FilePatch, ApplyPatchOptions, PatchChange, ApplyPatchResult, StructuredFileBackend, ShellRequest, TerminationState, ShellResult, ProcessHandle, StructuredShellBackend, StructuredExecutionBackend } from "./backend.types";
import { OperationNames } from "./backend.types";

export type { LayerState } from "./backend.types";
export type { Capabilities } from "./backend.types";
export type { Command } from "./backend.types";
export type { RunOptions } from "./backend.types";
export type { RunResult } from "./backend.types";
export type { ExecutionBackend } from "./backend.types";
export type { OperationName } from "./backend.types";
export type { OperationCapabilityReport } from "./backend.types";
export type { FileStatSnapshot } from "./backend.types";
export type { ExpectedStat } from "./backend.types";
export type { OpenOptions } from "./backend.types";
export type { OpenedFile } from "./backend.types";
export type { ListEntry } from "./backend.types";
export type { BackendEvidence } from "./backend.types";
export type { StructuredResult } from "./backend.types";
export type { FilePatch } from "./backend.types";
export type { ApplyPatchOptions } from "./backend.types";
export type { PatchChange } from "./backend.types";
export type { ApplyPatchResult } from "./backend.types";
export type { StructuredFileBackend } from "./backend.types";
export type { ShellRequest } from "./backend.types";
export type { TerminationState } from "./backend.types";
export type { ShellResult } from "./backend.types";
export type { ProcessHandle } from "./backend.types";
export type { StructuredShellBackend } from "./backend.types";
export type { StructuredExecutionBackend } from "./backend.types";
export { OperationNames } from "./backend.types";

export function operationState(report: OperationCapabilityReport, operation: OperationName): LayerState {
  return report.operations[operation] ?? "unsupported";
}

export function assertOperation(report: OperationCapabilityReport, operation: OperationName): void {
  const state = operationState(report, operation);
  if (state === "degraded") {
    throw new Error(`OPERATION_UNAVAILABLE: ${operation} is degraded (CRITICAL_LAYER_DEGRADED)`);
  }
  if (state !== "active") throw new Error(`OPERATION_UNAVAILABLE: ${operation} is ${state}`);
}

/** 文件句柄快照：打开后用 fstat 校验目标，降低 path→open 之间的 TOCTOU 窗口。 */
export function isStructuredExecutionBackend(value: unknown): value is StructuredExecutionBackend {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<StructuredExecutionBackend>;
  return (
    typeof candidate.name === "string" &&
    typeof candidate.capabilities === "function" &&
    typeof candidate.run === "function" &&
    typeof candidate.operations === "object" &&
    typeof candidate.file === "object" &&
    typeof candidate.shell === "object" &&
    typeof candidate.evidence === "function"
  );
}

export const CRITICAL_LAYERS = ["isolation", "seccomp", "fsConfinement"] as const;

export type CapabilityKey = keyof Capabilities;

export function criticalLayerFailures(capabilities: Capabilities): CapabilityKey[] {
  // 关键层只有 active 才代表强制已生效；degraded/unsupported/disabled 都必须失败关闭。
  return CRITICAL_LAYERS.filter((layer) => capabilities[layer] !== "active");
}

export function isCriticalLayerDegraded(capabilities: Capabilities): boolean {
  return criticalLayerFailures(capabilities).length > 0;
}

export function assertEnforcement(capabilities: Capabilities): void {
  const failures = criticalLayerFailures(capabilities);
  if (failures.length > 0) throw new Error(`CRITICAL_LAYER_DEGRADED: ${failures.join(",")}`);
}

/** 工作目录必须落在允许目录内；符号/reparse 解析交由底层句柄检查完成。 */
export function assertWorkspaceConfined(cwd: string, allowed: readonly string[]): void {
  // 延迟引入避免 backend 与平台实现互相依赖；此处仅做纯词法判断。
  const resolved = resolveLike(cwd);
  const inside = allowed.some((directory) => {
    const base = resolveLike(directory);
    const rel = relativeLike(base, resolved);
    return rel === "" || (!rel.startsWith("..") && !isAbsoluteLike(rel));
  });
  if (!inside) throw new Error(`TOOL_CONFINEMENT_VIOLATION: cwd ${cwd} is outside allowed directories`);
}

export interface BackendConfig {
  readonly name: string;
  readonly capabilities: Capabilities;
  readonly executor: (command: Command, options?: RunOptions) => RunResult | Promise<RunResult>;
  readonly operations?: OperationCapabilityReport;
  readonly file?: StructuredFileBackend;
  readonly shell?: StructuredShellBackend;
  readonly evidence?: () => readonly BackendEvidence[];
}

export function createExecutionBackend(config: BackendConfig): ExecutionBackend {
  if (config.file !== undefined && config.shell !== undefined && config.operations !== undefined) {
    return createStructuredExecutionBackend(config);
  }
  return {
    name: config.name,
    capabilities: () => ({ ...config.capabilities }),
    async run(command: Command, options?: RunOptions): Promise<RunResult> {
      assertEnforcement(config.capabilities);
      return config.executor(command, options);
    },
    dispose: () => {},
  };
}

export function createStructuredExecutionBackend(config: BackendConfig): StructuredExecutionBackend {
  const operations = config.operations ?? { operations: {} };
  const evidence = config.evidence ?? (() => []);
  return {
    name: config.name,
    capabilities: () => ({ ...config.capabilities }),
    operations,
    file: config.file ?? failClosedFileBackend(config.name, operations, evidence),
    shell: config.shell ?? failClosedShellBackend(config.name, operations, evidence),
    evidence,
    async run(command: Command, options?: RunOptions): Promise<RunResult> {
      assertEnforcement(config.capabilities);
      return config.executor(command, options);
    },
    dispose: () => {},
  };
}

function failResult(
  backend: string,
  operation: OperationName,
  code: string,
  error: string,
  target?: string
): StructuredResult<never> {
  return {
    ok: false,
    code,
    error,
    evidence: { backend, operation, target, at: Date.now(), ok: false },
  };
}

function failClosedFileBackend(
  backend: string,
  operations: OperationCapabilityReport,
  evidence: () => readonly BackendEvidence[]
): StructuredFileBackend {
  const deny = async (operation: OperationName, target?: string) => {
    const record: BackendEvidence = { backend, operation, target, at: Date.now(), ok: false };
    void record; // 证据由外层 evidence() 统一汇总
    return failResult(backend, operation, "OPERATION_UNAVAILABLE", `${operation} is ${operationState(operations, operation)}`, target);
  };
  void evidence;
  return {
    open: (path) => deny("file.read", path),
    read: (path) => deny("file.read", path),
    list: (path) => deny("file.list", path),
    write: (path) => deny("file.write", path),
    applyPatch: () => deny("file.applyPatch"),
  };
}

function failClosedShellBackend(
  backend: string,
  operations: OperationCapabilityReport,
  evidence: () => readonly BackendEvidence[]
): StructuredShellBackend {
  void evidence;
  return {
    start: () => Promise.resolve(failResult(backend, "shell.start", "OPERATION_UNAVAILABLE", `shell.start is ${operationState(operations, "shell.start")}`)),
  };
}

/**
 * 未接入真实执行器时的占位能力：所有层都声明 unsupported。
 * 关键层只有 active 才算强制生效，因此能力探测会立刻判定为降级并失败关闭。
 */
export const UNCONNECTED_CAPABILITIES: Capabilities = Object.freeze({
  isolation: "unsupported",
  seccomp: "unsupported",
  fsConfinement: "unsupported",
  auditSink: "unsupported",
  egressDefaultDeny: "unsupported",
});

export interface UnconnectedBackendOptions {
  readonly name?: string;
  readonly reason?: string;
}

/** 占位后端：能力声明与实际一致（unsupported），不会把"未执行"伪装成成功。 */
export function createUnconnectedBackend(options: UnconnectedBackendOptions = {}): ExecutionBackend {
  const reason = options.reason ?? "NO_REAL_EXECUTION_BACKEND: 未配置真实隔离执行后端";
  return createExecutionBackend({
    name: options.name ?? "unconnected-placeholder",
    capabilities: UNCONNECTED_CAPABILITIES,
    executor: () => ({ exitCode: 1, stdout: "", stderr: reason, isolated: null }),
  });
}

/** 后端档位与平台支持矩阵。 */
export type BackendProfile =
  | "local-safe"
  | "local-full"
  | "inproc-vm"
  | "bwrap-session"
  | "container"
  | "remote"
  | "microvm";

export const BACKEND_PROFILES: readonly BackendProfile[] = Object.freeze([
  "local-safe",
  "local-full",
  "inproc-vm",
  "bwrap-session",
  "container",
  "remote",
  "microvm",
]);

export type NodePlatform =
  | "win32"
  | "linux"
  | "darwin"
  | "freebsd"
  | "openbsd"
  | "android"
  | "aix"
  | "sunos"
  | "cygwin"
  | "haiku";

export function currentPlatform(): NodePlatform {
  return process.platform as NodePlatform;
}

export interface ProfileSupport {
  readonly profile: BackendProfile;
  readonly platform: NodePlatform;
  readonly capabilities: Capabilities;
  readonly operations: OperationCapabilityReport;
  readonly reason: string | null;
}

/**
 * 系统级沙箱支持报告（T-20 / F-T13-01）。
 * 未接入真实 seccomp/jail 时一律 unsupported；Windows 明确标为平台受限。
 * 禁止用合成 marker 冒充 active：该报告只描述事实，不产生任何能力。
 */
export interface SystemSandboxSupport {
  readonly state: "active" | "degraded" | "unsupported";
  readonly platform: NodePlatform;
  readonly platformLimited: boolean;
  readonly mechanism: string | null;
  readonly reason: string;
}

export function systemSandboxSupport(
  platform: NodePlatform = currentPlatform()
): SystemSandboxSupport {
  if (platform === "win32") {
    return {
      state: "unsupported",
      platform,
      platformLimited: true,
      mechanism: null,
      reason:
        "PLATFORM_LIMITED: Windows 无 seccomp/jail 系统级沙箱；无进程内 API/native addon，Job Object 仅能经 PowerShell 进程外 P/Invoke 且不完整限制 fs/network，AppContainer 需打包身份；插件在普通子进程 vm 内求值，失败关闭，不声明 active（权威证据：reports/sandbox-feasibility.md）",
    };
  }
  return {
    state: "unsupported",
    platform,
    platformLimited: false,
    mechanism: null,
    reason:
      "NO_REAL_SYSTEM_SANDBOX: 未接入 bwrap/seccomp/microvm；插件在普通子进程 vm 内求值，失败关闭，不声明 active（权威证据：reports/sandbox-feasibility.md）",
  };
}

const ALL_UNSUPPORTED: OperationCapabilityReport = Object.freeze({
  operations: Object.freeze({
    "file.read": "unsupported",
    "file.list": "unsupported",
    "file.write": "unsupported",
    "file.applyPatch": "unsupported",
    "shell.start": "unsupported",
    "session.open": "unsupported",
    cleanup: "unsupported",
  }) as Readonly<Partial<Record<OperationName, LayerState>>>,
});

/**
 * 沙箱档位在未接入真实执行器（bwrap/container/远端/microvm）时一律不声明 active。
 * Windows 下隔离/seccomp 明确 unsupported；其他平台为未接线的 degraded，同样失败关闭。
 */
export function profileSupport(profile: BackendProfile, platform: NodePlatform = currentPlatform()): ProfileSupport {
  if (profile === "local-full") {
    // 真实 shell 执行器已接入（T-12），文件系统边界为 active；
    // isolation/seccomp 未引入系统级沙箱，必须如实标记 unsupported，不能声明 active。
    return {
      profile,
      platform,
      capabilities: {
        isolation: "unsupported",
        seccomp: "unsupported",
        fsConfinement: "active",
        auditSink: "unsupported",
        egressDefaultDeny: "unsupported",
      },
      operations: {
        operations: {
          "file.read": "active",
          "file.list": "active",
          "file.write": "active",
          "file.applyPatch": "active",
          "shell.start": "active",
          "session.open": "active",
          cleanup: "active",
        },
      },
      reason: null,
    };
  }
  if (profile === "local-safe") {
    return {
      profile,
      platform,
      capabilities: {
        isolation: "unsupported",
        seccomp: "unsupported",
        fsConfinement: "active",
        auditSink: "unsupported",
        egressDefaultDeny: "unsupported",
      },
      operations: {
        operations: {
          "file.read": "active",
          "file.list": "active",
          "file.write": "active",
          "file.applyPatch": "active",
          "shell.start": "unsupported",
          "session.open": "unsupported",
          cleanup: "active",
        },
      },
      reason: null,
    };
  }

  const isolation: LayerState = platform === "win32" ? "unsupported" : "degraded";
  const seccomp: LayerState = platform === "linux" ? "degraded" : "unsupported";
  return {
    profile,
    platform,
    capabilities: {
      isolation,
      seccomp,
      fsConfinement: platform === "win32" ? "unsupported" : "degraded",
      auditSink: "unsupported",
      egressDefaultDeny: "unsupported",
    },
    operations: ALL_UNSUPPORTED,
    reason: `${profile}: NO_REAL_SANDBOX_EXECUTOR@${platform}; fail-closed`,
  };
}

/** 供 shell backend 复用的 egress 断言：默认拒绝，平台 deny 优先。 */
export function assertShellEgress(policy: EgressPolicy, target: EgressTarget): void {
  if (!isEgressAllowed(policy, target)) throw new Error("EGRESS_DENIED");
}

