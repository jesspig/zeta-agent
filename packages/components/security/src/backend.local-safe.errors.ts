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

export function fileErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("CONFINEMENT")) return "CONFINEMENT_VIOLATION";
  if (message.includes("NOFOLLOW")) return "NOFOLLOW_VIOLATION";
  if (message.includes("OPEN_RACE")) return "OPEN_RACE_VIOLATION";
  if (message.includes("EXPECTED_STAT")) return "EXPECTED_STAT_MISMATCH";
  if (message.includes("FILE_TYPE")) return "UNSUPPORTED_FILE_TYPE";
  if (message.includes("INJECTED_WRITE")) return "INJECTED_WRITE_FAILURE";
  if (message.includes("ENOSPC") || message.includes("WRITE_STALL") || message.includes("WRITE_INCOMPLETE")) {
    return "WRITE_INCOMPLETE";
  }
  return "FILE_OPERATION_FAILED";
}

export function legacyFailResult(
  backend: string,
  operation: OperationName,
  code: string,
  error: string,
  target?: string
): StructuredResult<never> {
  return { ok: false, code, error, evidence: { backend, operation, target, at: Date.now(), ok: false } };
}

export function shellErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("OPERATION_UNAVAILABLE")) return "OPERATION_UNAVAILABLE";
  if (message.includes("CONFINEMENT")) return "CONFINEMENT_VIOLATION";
  if (message.includes("EGRESS")) return "EGRESS_DENIED";
  return "SHELL_OPERATION_FAILED";
}

export function asExpected(stat: FileStatSnapshot): ExpectedStat {
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}
