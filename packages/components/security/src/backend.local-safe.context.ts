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

export function createLocalSafeContext(options: LocalSafeBackendOptions = {}) {
  const name = options.name ?? "local-safe";
  const allowed = options.allowedDirectories ?? [];
  const platform = options.platform ?? currentPlatform();
  const now = options.now ?? Date.now;
  const evidenceLog: BackendEvidence[] = [];
  const support = profileSupport("local-safe", platform);
  const operations: OperationCapabilityReport =
    options.operations === undefined
      ? support.operations
      : { operations: { ...support.operations.operations, ...options.operations } };

  const record = (operation: OperationName, target: string | undefined, ok: boolean): BackendEvidence => {
    const entry: BackendEvidence = { backend: name, operation, target, at: now(), ok };
    evidenceLog.push(entry);
    return entry;
  };
  const success = <T>(operation: OperationName, target: string | undefined, value: T): StructuredResult<T> => ({
    ok: true,
    value,
    evidence: record(operation, target, true),
  });
  const failure = (operation: OperationName, target: string | undefined, code: string, error: string): StructuredResult<never> => ({
    ok: false,
    code,
    error,
    evidence: record(operation, target, false),
  });
  return { options, name, allowed, platform, now, evidenceLog, support, operations, record, success, failure };
}
export type LocalSafeContext = ReturnType<typeof createLocalSafeContext>;
