import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createNodeProcessLauncher, filterProcessEnv, type ProcessLauncher } from "@zeta-agent/process";
import {
  assertOperation,
  assertShellEgress,
  createStructuredExecutionBackend,
  currentPlatform,
  isCriticalLayerDegraded,
  isStructuredExecutionBackend,
  profileSupport,
  type BackendEvidence,
  type Capabilities,
  type ExpectedStat,
  type ExecutionBackend,
  type FilePatch,
  type FileStatSnapshot,
  type LayerState,
  type ListEntry,
  type NodePlatform,
  type OpenOptions,
  type OpenedFile,
  type OperationCapabilityReport,
  type OperationName,
  type ProcessHandle,
  type ShellRequest,
  type ShellResult,
  type StructuredExecutionBackend,
  type StructuredFileBackend,
  type StructuredResult,
  type StructuredShellBackend,
} from "./backend";
import { assertNofollow, confinedPath, countOccurrences, isInside, matchesExpected, replaceAll, safeFlags, snapshot } from "./path-boundary";

import type { LocalSafeBackendOptions } from "./backend.local-safe.types";
import { asExpected, fileErrorCode, legacyFailResult, shellErrorCode } from "./backend.local-safe.errors";
import { createLocalSafeBackend } from "./backend.local-safe";

export function createLocalFullBackend(options: LocalSafeBackendOptions = {}): StructuredExecutionBackend {
  const support = profileSupport("local-full", options.platform ?? currentPlatform());
  return createLocalSafeBackend({
    ...options,
    name: options.name ?? "local-full",
    operations: {
      ...support.operations.operations,
      ...options.operations,
    },
  });
}

export function resolveStructuredBackend(
  backend: ExecutionBackend,
  allowedDirectories: readonly string[] = []
): StructuredExecutionBackend {
  if (isStructuredExecutionBackend(backend)) return backend;
  const local = createLocalSafeBackend({ allowedDirectories });
  const evidenceLog: BackendEvidence[] = [];
  const operations: OperationCapabilityReport = inferLegacyOperations(backend.capabilities());
  const gated = createGatedStructuredBackend({
    name: backend.name,
    operations,
    evidence: evidenceLog,
    authorize: async (operation, target) => {
      const arg =
        operation === "file.applyPatch"
          ? "fs:edit"
          : operation.startsWith("file.")
            ? `fs:${operation.slice("file.".length)}`
            : operation;
      try {
        const result = await backend.run({ argv: [arg, target ?? ""] });
        if (result.exitCode !== 0) {
          return `BACKEND_DENIED: exit ${result.exitCode}`;
        }
      } catch (error) {
        return `BACKEND_ERROR: ${error instanceof Error ? error.message : String(error)}`;
      }
      return undefined;
    },
    delegate: local,
    allowedDirectories,
  });
  /**
   * 旧式 backend 的结构化 shell 适配：工具层只调用 shell.start(ShellRequest)，
   * 由这里以 "shell.start" 标记 + 完整 argv 交给 backend.run 授权执行，
   * 杜绝 {argv:[flag,command]} 形式的直接绕过。
   */
  const legacyShell: StructuredShellBackend = {
    async start(request) {
      try {
        assertOperation(operations, "shell.start");
        const result = await backend.run({ argv: ["shell.start", ...request.argv] });
        evidenceLog.push({ backend: backend.name, operation: "shell.start", target: request.cwd, at: Date.now(), ok: result.exitCode === 0 });
        if (result.exitCode !== 0) {
          return legacyFailResult(backend.name, "shell.start", "SHELL_EXEC_FAILED", `exit ${result.exitCode}`, request.cwd);
        }
        const handle: ProcessHandle = {
          pid: undefined,
          exited: Promise.resolve({
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            terminated: false,
            truncated: false,
            termination: "confirmed",
          }),
          cancel: async () => {},
        };
        return {
          ok: true,
          value: handle,
          evidence: { backend: backend.name, operation: "shell.start", target: request.cwd, at: Date.now(), ok: true },
        };
      } catch (error) {
        evidenceLog.push({ backend: backend.name, operation: "shell.start", target: request.cwd, at: Date.now(), ok: false });
        return legacyFailResult(backend.name, "shell.start", "SHELL_EXEC_FAILED", String((error as Error).message), request.cwd);
      }
    },
  };

  return createStructuredExecutionBackend({
    name: backend.name,
    capabilities: { ...backend.capabilities() },
    executor: (command, runOptions) => backend.run(command, runOptions),
    operations,
    file: gated.file,
    shell: legacyShell,
    evidence: () => [...evidenceLog],
  });
}

function inferLegacyOperations(capabilities: Capabilities): OperationCapabilityReport {
  const state = isCriticalLayerDegraded(capabilities) ? "degraded" : "active";
  const operations = Object.fromEntries(
    ["file.read", "file.list", "file.write", "file.applyPatch", "shell.start", "session.open", "cleanup"].map(
      (name) => [name, state]
    )
  ) as Readonly<Partial<Record<OperationName, "active" | "degraded">>>;
  return { operations };
}

interface GatedConfig {
  readonly name: string;
  readonly operations: OperationCapabilityReport;
  readonly evidence: BackendEvidence[];
  readonly authorize: (operation: OperationName, target: string | undefined) => Promise<string | undefined>;
  readonly delegate: StructuredExecutionBackend;
  readonly allowedDirectories: readonly string[];
}

/** run() 授权 → 委托真实边界；证据与失败关闭集中在此。 */
export function createGatedStructuredBackend(config: GatedConfig): {
  file: StructuredFileBackend;
  shell: StructuredShellBackend;
} {
  const fail = (operation: OperationName, target: string | undefined, code: string, error: string): StructuredResult<never> => {
    const evidence: BackendEvidence = { backend: config.name, operation, target, at: Date.now(), ok: false };
    config.evidence.push(evidence);
    return { ok: false, code, error, evidence };
  };
  const pass = (operation: OperationName, target: string | undefined): void => {
    config.evidence.push({ backend: config.name, operation, target, at: Date.now(), ok: true });
  };
  const gate = async (operation: OperationName, target: string | undefined): Promise<StructuredResult<never> | undefined> => {
    assertOperation(config.operations, operation);
    const denial = await config.authorize(operation, target);
    if (denial !== undefined) return fail(operation, target, "BACKEND_DENIED", denial);
    return undefined;
  };

  // 越界目标在授权前就被拒绝：既不留 backend 调用证据，也不触碰宿主。
  const preflight = (operation: OperationName, path: string): StructuredResult<never> | undefined => {
    try {
      confinedPath(path, config.allowedDirectories);
      return undefined;
    } catch (error) {
      return fail(operation, path, "CONFINEMENT_VIOLATION", String((error as Error).message));
    }
  };

  const file: StructuredFileBackend = {
    async open(path, opts) {
      const bad = preflight("file.read", path);
      if (bad !== undefined) return bad;
      const denied = await gate("file.read", path);
      if (denied !== undefined) return denied;
      const result = await config.delegate.file.open(path, opts);
      pass("file.read", path);
      return result;
    },
    async read(path, opts) {
      const bad = preflight("file.read", path);
      if (bad !== undefined) return bad;
      const denied = await gate("file.read", path);
      if (denied !== undefined) return denied;
      const result = await config.delegate.file.read(path, opts);
      pass("file.read", path);
      return result;
    },
    async list(path) {
      const bad = preflight("file.list", path);
      if (bad !== undefined) return bad;
      const denied = await gate("file.list", path);
      if (denied !== undefined) return denied;
      const result = await config.delegate.file.list(path);
      pass("file.list", path);
      return result;
    },
    async write(path, content, opts) {
      const bad = preflight("file.write", path);
      if (bad !== undefined) return bad;
      const denied = await gate("file.write", path);
      if (denied !== undefined) return denied;
      const result = await config.delegate.file.write(path, content, opts);
      pass("file.write", path);
      return result;
    },
    async applyPatch(patches, opts) {
      const operation = opts?.operation ?? "file.applyPatch";
      for (const patch of patches) {
        const bad = preflight(operation, patch.path);
        if (bad !== undefined) return bad;
      }
      const denied = await gate(operation, patches[0]?.path);
      if (denied !== undefined) return denied;
      const result = await config.delegate.file.applyPatch(patches, opts);
      pass(operation, patches[0]?.path);
      return result;
    },
  };

  const shell: StructuredShellBackend = {
    async start(request) {
      const denied = await gate("shell.start", request.cwd);
      if (denied !== undefined) return denied;
      const result = await config.delegate.shell.start(request);
      pass("shell.start", request.cwd);
      return result;
    },
  };

  return { file, shell };
}

export interface StructuredRecordingOptions {
  readonly runExitCode?: number;
  readonly runThrow?: Error;
  readonly allowedDirectories?: readonly string[];
}

/** 测试用结构化后端：记录每次 run/结构化操作，可注入失败验证宿主零变化。 */
export function createStructuredRecordingBackend(options: StructuredRecordingOptions = {}): StructuredExecutionBackend {
  const evidenceLog: BackendEvidence[] = [];
  const local = createLocalSafeBackend({ allowedDirectories: options.allowedDirectories ?? [] });
  const operations: OperationCapabilityReport = {
    operations: {
      "file.read": "active",
      "file.list": "active",
      "file.write": "active",
      "file.applyPatch": "active",
      "shell.start": "active",
      "session.open": "active",
      cleanup: "active",
    },
  };
  const gated = createGatedStructuredBackend({
    name: "structured-recording-backend",
    operations,
    evidence: evidenceLog,
    authorize: async (operation, target) => {
      void target;
      if (options.runThrow !== undefined) throw options.runThrow;
      const exitCode = options.runExitCode ?? 0;
      if (exitCode !== 0) return `exit ${exitCode}`;
      return undefined;
    },
    delegate: local,
    allowedDirectories: options.allowedDirectories ?? [],
  });
  return createStructuredExecutionBackend({
    name: "structured-recording-backend",
    capabilities: {
      isolation: "active",
      seccomp: "active",
      fsConfinement: "active",
      auditSink: "active",
      egressDefaultDeny: "active",
    },
    executor: () => ({ exitCode: options.runExitCode ?? 0, stdout: "", stderr: "", isolated: null }),
    operations,
    file: gated.file,
    shell: gated.shell,
    evidence: () => [...evidenceLog],
  });
}

/** 按 profile 构造后端：local-safe 收敛、local-full 真实可执行；沙箱档位明确失败关闭。 */
export function createProfileBackend(
  profile: Parameters<typeof profileSupport>[0],
  options: { readonly platform?: NodePlatform; readonly allowedDirectories?: readonly string[] } = {}
): StructuredExecutionBackend {
  const support = profileSupport(profile, options.platform ?? currentPlatform());
  if (profile === "local-safe") {
    return createLocalSafeBackend({ allowedDirectories: options.allowedDirectories ?? [] });
  }
  if (profile === "local-full") {
    return createLocalFullBackend({ allowedDirectories: options.allowedDirectories ?? [] });
  }
  return createStructuredExecutionBackend({
    name: profile,
    capabilities: { ...support.capabilities },
    executor: () => ({ exitCode: 1, stdout: "", stderr: support.reason ?? "UNSUPPORTED", isolated: null }),
    operations: support.operations,
    evidence: () => [],
  });
}
