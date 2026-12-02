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
import { asExpected, fileErrorCode } from "./backend.local-safe.errors";

export function createLocalSafeFileBackend(ctx: LocalSafeContext, io: LocalSafeIO): StructuredFileBackend {
  const { options, allowed, operations, record, success, failure } = ctx;
  const { openChecked, writeChecked } = io;
  const file: StructuredFileBackend = {
    async open(path, opts) {
      assertOperation(operations, "file.read");
      try {
        const { fd, stat, target } = openChecked(path, false, opts);
        let closed = false;
        const handle: OpenedFile = {
          path: target,
          stat,
          async readText() {
            if (closed) throw new Error("FILE_HANDLE_CLOSED");
            const content = readFileSync(fd, "utf8");
            return { content, stat: snapshot(fstatSync(fd)) };
          },
          async close() {
            if (closed) return;
            closed = true;
            closeSync(fd);
          },
        };
        return success("file.read", path, handle);
      } catch (error) {
        return failure("file.read", path, fileErrorCode(error), String((error as Error).message));
      }
    },
    async read(path, opts) {
      assertOperation(operations, "file.read");
      try {
        const { fd, stat, target } = openChecked(path, false, opts);
        try {
          const content = readFileSync(fd, "utf8");
          const after = snapshot(fstatSync(fd));
          if (!matchesExpected(after, opts?.expected)) throw new Error("EXPECTED_STAT_MISMATCH");
          void target;
          return success("file.read", path, { content, stat: after });
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        return failure("file.read", path, fileErrorCode(error), String((error as Error).message));
      }
    },
    async list(path) {
      assertOperation(operations, "file.list");
      try {
        const target = confinedPath(path, allowed);
        assertNofollow(resolve(path), target);
        const stat = lstatSync(target);
        if (!stat.isDirectory()) throw new Error("NOT_A_DIRECTORY");
        const entries: ListEntry[] = readdirSync(target, { withFileTypes: true }).map((entry) => ({
          name: entry.name,
          type: entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : entry.isFile() ? "file" : "other",
        }));
        return success("file.list", path, { entries, stat: snapshot(stat) });
      } catch (error) {
        return failure("file.list", path, fileErrorCode(error), String((error as Error).message));
      }
    },
    async write(path, content, opts) {
      assertOperation(operations, "file.write");
      try {
        const { before, after } = writeChecked(path, content, opts);
        void before;
        return success("file.write", path, { bytes: Buffer.byteLength(content, "utf8"), stat: after });
      } catch (error) {
        return failure("file.write", path, fileErrorCode(error), String((error as Error).message));
      }
    },
    async applyPatch(patches, applyOptions) {
      const operation = applyOptions?.operation ?? "file.applyPatch";
      try {
        assertOperation(operations, operation);
      } catch (error) {
        return failure(operation, undefined, "OPERATION_UNAVAILABLE", String((error as Error).message));
      }
      const prepared: Array<{
        path: string;
        original: string;
        content: string;
        before: FileStatSnapshot;
        replacements: number;
      }> = [];
      for (const patch of patches) {
        try {
          assertOperation(operations, patch.capability ?? "file.write");
        } catch (error) {
          return failure(operation, patch.path, "OPERATION_UNAVAILABLE", String((error as Error).message));
        }
        if (patch.from.length === 0) {
          return failure(operation, patch.path, "PATCH_VALIDATION_FAILED", "from must not be empty");
        }
        const read = await file.read(patch.path, { expected: patch.expected });
        if (!read.ok) return failure(operation, patch.path, "PATCH_VALIDATION_FAILED", read.error);
        const replacements = countOccurrences(read.value.content, patch.from);
        if (replacements === 0) {
          return failure(operation, patch.path, "PATCH_VALIDATION_FAILED", `pattern not found in ${patch.path}`);
        }
        prepared.push({
          path: patch.path,
          original: read.value.content,
          content: replaceAll(read.value.content, patch.from, patch.to),
          before: read.value.stat,
          replacements,
        });
      }

      if (applyOptions?.dryRun === true) {
        return success(operation, undefined, {
          applied: [],
          rolledBack: [],
          dryRun: true,
          changes: prepared.map((item) => ({
            path: item.path,
            replacements: item.replacements,
            bytes: Buffer.byteLength(item.content, "utf8"),
            before: item.before,
            after: item.before,
          })),
        });
      }

      const applied: string[] = [];
      const changes: Array<{
        path: string;
        replacements: number;
        bytes: number;
        before: FileStatSnapshot;
        after: FileStatSnapshot;
      }> = [];
      for (const item of prepared) {
        try {
          const written = await file.write(item.path, item.content, { expected: asExpected(item.before) });
          if (!written.ok) throw new Error(written.error);
          applied.push(item.path);
          changes.push({
            path: item.path,
            replacements: item.replacements,
            bytes: written.value.bytes,
            before: item.before,
            after: written.value.stat,
          });
        } catch (error) {
          const rolledBack: string[] = [];
          for (const path of [...applied].reverse()) {
            const original = prepared.find((item2) => item2.path === path);
            if (original === undefined) continue;
            const restore = await file.write(path, original.original, {});
            if (restore.ok) rolledBack.push(path);
          }
          return failure(operation, item.path, "PATCH_WRITE_FAILED", `${String((error as Error).message)}; rolledBack=${rolledBack.join(",")}`);
        }
      }
      return success(operation, undefined, { applied, rolledBack: [], dryRun: false, changes });
    },
  };
  return file;
}
