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
export { confinedPath } from "./path-boundary";
import type { LocalSafeBackendOptions } from "./backend.local-safe.types";
import { createLocalSafeContext } from "./backend.local-safe.context";
import { createLocalSafeFileBackend } from "./backend.local-safe.file";
import { createLocalSafeIO } from "./backend.local-safe.io";
import { createLocalSafeShellBackend } from "./backend.local-safe.shell";

export type { WriteStage, OpenRaceStage, LocalSafeBackendOptions, SpawnedProcess, OutputSink, SpawnOptions, SpawnImpl } from "./backend.local-safe.types";
export { buildShellEnv, enforceOutputLimit } from "./backend.shell-runtime";
export type { OutputLimit } from "./backend.shell-runtime";
export { createLocalFullBackend, resolveStructuredBackend, createGatedStructuredBackend, createStructuredRecordingBackend, createProfileBackend } from "./backend.local-safe.profiles";
export type { StructuredRecordingOptions } from "./backend.local-safe.profiles";

export function createLocalSafeBackend(options: LocalSafeBackendOptions = {}): StructuredExecutionBackend {
  const ctx = createLocalSafeContext(options);
  const io = createLocalSafeIO(ctx);
  const file = createLocalSafeFileBackend(ctx, io);
  const shell = createLocalSafeShellBackend(ctx, io);
  return createStructuredExecutionBackend({
    name: ctx.name,
    capabilities: { ...ctx.support.capabilities } as Capabilities,
    executor: () => ({ exitCode: 1, stdout: "", stderr: "SHELL_UNSUPPORTED_ON_LOCAL_SAFE", isolated: null }),
    operations: ctx.operations,
    file,
    shell,
    evidence: () => [...ctx.evidenceLog],
  });
}
