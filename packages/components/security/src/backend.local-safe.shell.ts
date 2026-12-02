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

import type { LocalSafeContext } from "./backend.local-safe.context";
import type { LocalSafeIO } from "./backend.local-safe.io";
import { buildShellEnv, defaultSpawn, enforceOutputLimit } from "./backend.shell-runtime";
import { shellErrorCode } from "./backend.local-safe.errors";

export function createLocalSafeShellBackend(ctx: LocalSafeContext, _io: LocalSafeIO): StructuredShellBackend {
  const { options, allowed, platform, operations, record, success, failure } = ctx;
  const spawnImpl = options.spawn ?? defaultSpawn(platform, options.launcher);
  const defaultGraceMs = options.terminationGraceMs ?? 2000;
function assertWorkspaceConfinedInBackend(cwd: string, allowed: readonly string[]): void {
  const absolute = resolve(cwd);
  if (!allowed.some((directory) => isInside(absolute, resolve(directory)))) {
    throw new Error(`TOOL_CONFINEMENT_VIOLATION: cwd ${cwd} is outside allowed directories`);
  }
}
  const shell: StructuredShellBackend = {
    async start(request) {
      try {
        assertOperation(operations, "shell.start");
        assertWorkspaceConfinedInBackend(request.cwd, allowed);
        if (request.egress?.target !== undefined) {
          assertShellEgress(request.egress.policy, request.egress.target);
        }
        if (request.egress !== undefined && request.egress.target === undefined) {
          throw new Error("EGRESS_DENIED: shell requires an explicit target under egress binding");
        }
        const env = buildShellEnv(request.env ?? {}, request);
        const maxBytes = request.maxOutputBytes ?? 1024 * 1024;
        let stdout = "";
        let stderr = "";
        let truncated = false;
        const child = spawnImpl(
          request.argv,
          {
            cwd: request.cwd,
            env,
            maxOutputBytes: maxBytes,
            ...(request.maxCpuMs === undefined ? {} : { maxCpuMs: request.maxCpuMs }),
            ...(request.maxRuntimeMs === undefined ? {} : { maxRuntimeMs: request.maxRuntimeMs }),
          },
          (kind: "stdout" | "stderr", chunk: string) => {
            if (kind === "stdout") {
              stdout += chunk;
              const limited = enforceOutputLimit(stdout, maxBytes);
              stdout = limited.stdout;
              if (limited.truncated) truncated = true;
            } else {
              stderr += chunk;
              const limited = enforceOutputLimit(stderr, maxBytes);
              stderr = limited.stdout;
              if (limited.truncated) truncated = true;
            }
          }
        );

        // 超时与外部 signal 都只经独立 AbortController 取消进程树，避免把
        // "发出 kill" 误当作 "已确认终止"。
        const controller = new AbortController();
        let abortReason: "external" | "timeout" | "manual" | undefined;
        let runtimeTimer: ReturnType<typeof setTimeout> | undefined;
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        let settle: (result: ShellResult) => void = () => {};
        const exited = new Promise<ShellResult>((resolveResult) => {
          settle = resolveResult;
        });
        const finish = (exitCode: number, termination: "confirmed" | "unknown"): void => {
          if (settled) return;
          settled = true;
          if (runtimeTimer !== undefined) clearTimeout(runtimeTimer);
          if (graceTimer !== undefined) clearTimeout(graceTimer);
          const unknown = termination === "unknown";
          settle({
            exitCode,
            stdout,
            stderr,
            terminated: truncated || abortReason !== undefined,
            truncated,
            termination,
            ...(unknown
              ? { reconciliation: `SHELL_TERMINATION_UNKNOWN:${abortReason ?? "cancel"};DO_NOT_RETRY` }
              : {}),
          });
          if (unknown) record("shell.start", request.cwd, false);
        };
        controller.signal.addEventListener(
          "abort",
          () => {
            if (settled) return;
            void Promise.resolve()
              .then(() => child.cancel())
              .catch(() => {});
            const graceMs = request.terminationGraceMs ?? defaultGraceMs;
            graceTimer = setTimeout(() => finish(-1, "unknown"), Math.max(0, graceMs));
          },
          { once: true }
        );
        const requestCancel = (reason: "external" | "timeout" | "manual"): void => {
          if (abortReason !== undefined) return;
          abortReason = reason;
          controller.abort();
        };
        const onExternalAbort = (): void => requestCancel("external");
        request.signal?.addEventListener("abort", onExternalAbort, { once: true });
        if (request.signal?.aborted === true) onExternalAbort();
        if (request.maxRuntimeMs !== undefined && request.maxRuntimeMs > 0) {
          runtimeTimer = setTimeout(() => requestCancel("timeout"), request.maxRuntimeMs);
        }
        void child.exited.then(
          (code: number) => finish(code, "confirmed"),
          () => finish(-1, "unknown")
        );

        const handle: ProcessHandle = {
          pid: child.pid,
          async cancel() {
            requestCancel("manual");
          },
          exited,
        };
        return success("shell.start", request.cwd, handle);
      } catch (error) {
        return failure("shell.start", request.cwd, shellErrorCode(error), String((error as Error).message));
      }
    },
  };
  return shell;
}
