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
import { sameSnapshot } from "./path-boundary";

export function createLocalSafeIO(ctx: LocalSafeContext) {
  const { options, allowed, name, now, operations, record, success, failure } = ctx;
  /**
   * 逐级 no-symlink 校验：从目标向上走到允许根目录，禁止任何路径段是符号链接/reparse point。
   * 与 confinedPath 的 realpath 校验叠加，缩小 realpath→open 之间被替换的窗口。
   */
  const assertNoSymlinkWithinAllowed = (target: string): void => {
    // 原始根用于停止遍历（macOS tmpdir 的 /var 是合法符号链接祖先），规范化根用于
    // 处理根目录自身的链接；只有配置根本身是链接时才拒绝，避免误伤系统链接祖先。
    const rawBases = allowed.map((directory) => resolve(directory));
    const canonicalBases = rawBases.map((directory) => {
      try {
        return realpathSync(directory);
      } catch {
        return directory;
      }
    });
    const inScope = (base: string): boolean => isInside(target, base) || target === base;
    const stop = new Set([...rawBases, ...canonicalBases].filter(inScope));
    const rawStop = new Set(rawBases.filter(inScope));
    let cursor = target;
    for (;;) {
      const resolved = resolve(cursor);
      if (stop.has(resolved)) {
        if (rawStop.has(resolved)) {
          try {
            if (lstatSync(cursor).isSymbolicLink()) {
              throw new Error("NOFOLLOW_VIOLATION: allowed root is a symbolic link/reparse point");
            }
          } catch (error) {
            if (error instanceof Error && error.message.includes("NOFOLLOW")) throw error;
          }
        }
        break;
      }
      try {
        const stat = lstatSync(cursor);
        if (stat.isSymbolicLink()) throw new Error("NOFOLLOW_VIOLATION: symbolic link/reparse point in path");
      } catch (error) {
        if (error instanceof Error && error.message.includes("NOFOLLOW")) throw error;
        // 中间层不存在交给后续 open/lstat 处理。
      }
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  };

  /** 打开后以 fstat 校验 dev/ino 与预检快照一致，阻断 realpath→open 的目标替换竞态。 */
  const openChecked = (path: string, write: boolean, opts: OpenOptions = {}): { fd: number; stat: FileStatSnapshot; target: string } => {
    if (opts.nofollow === false) throw new Error("NOFOLLOW_CANNOT_BE_DISABLED");
    const target = confinedPath(path, allowed);
    assertNofollow(resolve(path), target);
    assertNoSymlinkWithinAllowed(resolve(path));
    assertNoSymlinkWithinAllowed(target);

    let pre: FileStatSnapshot | undefined;
    try {
      const stat = lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error("NOFOLLOW_VIOLATION: target is a symbolic link");
      pre = snapshot(stat);
    } catch (error) {
      if (error instanceof Error && error.message.includes("NOFOLLOW")) throw error;
      if (!write) throw error;
    }
    options.openRaceHook?.("after-lstat-before-open", target);

    const flags = write
      ? safeFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT)
      : safeFlags(fsConstants.O_RDONLY);
    const fd = openSync(target, flags, 0o666);
    try {
      options.openRaceHook?.("after-open", target);
      const stat = snapshot(fstatSync(fd));
      if (pre !== undefined && !sameSnapshot(pre, stat)) {
        throw new Error("OPEN_RACE_VIOLATION: fd identity changed after precheck");
      }
      if (!stat.isFile) throw new Error("UNSUPPORTED_FILE_TYPE: only regular files are allowed");
      if (!matchesExpected(stat, opts.expected)) throw new Error("EXPECTED_STAT_MISMATCH");
      return { fd, stat, target };
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  };

  /**
   * 原子写入：同目录临时文件 → 完整写入循环（处理短写）→ fsync → rename → 目录 fsync。
   * 失败/中断时清理临时文件，宿主上只保留完整旧文件或完整新文件，绝不出现半写内容。
   */
  const writeChecked = (path: string, content: string, opts: OpenOptions = {}) => {
    if (opts.nofollow === false) throw new Error("NOFOLLOW_CANNOT_BE_DISABLED");
    const target = confinedPath(path, allowed);
    assertNofollow(resolve(path), target);
    assertNoSymlinkWithinAllowed(resolve(path));
    assertNoSymlinkWithinAllowed(target);
    if (options.failWrite?.(target) === true) throw new Error("INJECTED_WRITE_FAILURE");

    let before: FileStatSnapshot | undefined;
    try {
      const stat = lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error("NOFOLLOW_VIOLATION: target is a symbolic link");
      if (!stat.isFile) throw new Error("UNSUPPORTED_FILE_TYPE: only regular files are allowed");
      before = snapshot(stat);
    } catch (error) {
      if (error instanceof Error && (error.message.includes("NOFOLLOW") || error.message.includes("FILE_TYPE"))) throw error;
      // ENOENT：新建文件场景，before 留空。
    }
    if (opts.expected !== undefined) {
      if (before === undefined) throw new Error("EXPECTED_STAT_MISMATCH: file does not exist");
      if (!matchesExpected(before, opts.expected)) throw new Error("EXPECTED_STAT_MISMATCH");
    }
    options.writeHook?.("precheck", target);

    const dir = dirname(target);
    const tmp = join(dir, `.zeta-tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
    const buffer = Buffer.from(content, "utf8");
    let tmpFd: number | undefined;
    try {
      tmpFd = openSync(tmp, safeFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL), 0o600);
      options.writeHook?.("temp-opened", tmp);
      let written = 0;
      const chunkSize = options.maxWriteChunk ?? buffer.length;
      while (written < buffer.length) {
        const size = Math.min(chunkSize, buffer.length - written);
        const count = writeSync(tmpFd, buffer, written, size);
        if (count <= 0) throw new Error("WRITE_STALL: short write made no progress");
        written += count;
        options.writeHook?.("temp-writing", tmp);
      }
      if (written !== buffer.length) throw new Error("WRITE_INCOMPLETE: short write did not finish");
      fsyncSync(tmpFd);
      options.writeHook?.("temp-synced", tmp);
      closeSync(tmpFd);
      tmpFd = undefined;

      const tmpStat = snapshot(lstatSync(tmp));
      if (!tmpStat.isFile || tmpStat.size !== buffer.length) {
        throw new Error("WRITE_INCOMPLETE: temp file size mismatch");
      }

      if (before !== undefined) {
        let current: FileStatSnapshot | undefined;
        try {
          current = snapshot(lstatSync(target));
        } catch {
          current = undefined;
        }
        if (current === undefined || !sameSnapshot(before, current)) {
          throw new Error("OPEN_RACE_VIOLATION: target changed after precheck");
        }
      }
      options.writeHook?.("before-rename", tmp);
      renameSync(tmp, target);
      options.writeHook?.("renamed", target);

      // Windows 的目录句柄不支持 fsync；rename 本身仍是原子的，因此平台差异不视为写入失败。
      options.writeHook?.("dir-fsync", dir);
      try {
        const dirFd = openSync(dir, safeFlags(fsConstants.O_RDONLY));
        try {
          fsyncSync(dirFd);
        } finally {
          closeSync(dirFd);
        }
      } catch {
        // 平台不支持目录 fsync；崩溃安全性由同目录原子 rename 保证。
      }
      options.writeHook?.("complete", target);
    } catch (error) {
      if (tmpFd !== undefined) {
        try {
          closeSync(tmpFd);
        } catch {
          // 已关闭或句柄失效，忽略。
        }
      }
      try {
        unlinkSync(tmp);
      } catch {
        // 临时文件可能已被 rename 消费或从未创建，忽略。
      }
      throw error;
    }

    const after = snapshot(lstatSync(target));
    return { before: before ?? after, after };
  };
  return { assertNoSymlinkWithinAllowed, openChecked, writeChecked };
}
export type LocalSafeIO = ReturnType<typeof createLocalSafeIO>;
