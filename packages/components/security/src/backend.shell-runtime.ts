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
import type { SpawnImpl } from "./backend.local-safe.types";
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

export function buildShellEnv(
  base: Readonly<Record<string, string | undefined>>,
  options: {
    readonly denyEnv?: readonly string[];
    readonly fakeCredentials?: Readonly<Record<string, string>>;
  } = {}
): Record<string, string> {
  const env = filterProcessEnv(base, { deny: options.denyEnv });
  for (const [key, value] of Object.entries(options.fakeCredentials ?? {})) {
    env[key] = value;
  }
  return env;
}

export interface OutputLimit {
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export function enforceOutputLimit(stdout: string, maxBytes: number): OutputLimit {
  const bytes = Buffer.byteLength(stdout, "utf8");
  if (bytes <= maxBytes) return { stdout, stderr: "", truncated: false };
  let cut = stdout.length;
  while (cut > 0 && Buffer.byteLength(stdout.slice(0, cut), "utf8") > maxBytes) {
    cut -= 1;
  }
  return { stdout: stdout.slice(0, cut), stderr: "", truncated: true };
}

export function spawnFromLauncher(launcher: ProcessLauncher): SpawnImpl {
  return (argv, options, sink) => {
    const [command, ...args] = argv;
    if (command === undefined) throw new Error("SHELL_ARGV_EMPTY");
    const child = launcher.launch({
      command,
      args,
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== "win32",
      timeoutMs: options.maxRuntimeMs,
      killSignal: "SIGKILL",
      stdio: { stdin: "ignore" },
    });
    let cancelled = false;
    if (child.stdout !== null) {
      void (async () => {
        for await (const chunk of child.stdout) sink("stdout", String(chunk));
      })();
    }
    const stderr = child.stderr;
    if (stderr !== null) {
      void (async () => {
        for await (const chunk of stderr) sink("stderr", String(chunk));
      })();
    }
    return {
      pid: child.pid,
      async cancel() {
        if (cancelled) return;
        cancelled = true;
        if (child.cancel !== undefined) await child.cancel();
        else child.kill();
      },
      exited: child.exited.then((code) => code ?? -1),
    };
  };
}

export function defaultSpawn(_platform: NodePlatform, launcher?: ProcessLauncher): SpawnImpl {
  return spawnFromLauncher(launcher ?? createNodeProcessLauncher());
}

/** 结构化文件/进程边界：所有文件 I/O 与进程生成都封装在此，工具层不持有宿主 I/O。 */
