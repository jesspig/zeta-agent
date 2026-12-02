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

/** 原子写入的阶段；注入钩子可在此精确制造 ENOSPC/短写/崩溃，验证旧文件与完整新文件二选一。 */
export type WriteStage =
  | "precheck"
  | "temp-opened"
  | "temp-writing"
  | "temp-synced"
  | "before-rename"
  | "renamed"
  | "dir-fsync"
  | "complete";

/** realpath→open 竞态窗口的注入点：在 precheck 快照之后、open 之前替换目标。 */
export type OpenRaceStage = "after-lstat-before-open" | "after-open";

export interface LocalSafeBackendOptions {
  /** 后端自述名；local-full 复用同一真实边界时使用自己的名字。 */
  readonly name?: string;
  readonly allowedDirectories?: readonly string[];
  readonly platform?: NodePlatform;
  /** 故障注入：返回 true 时写入在触碰宿主前失败，用于回滚测试。 */
  readonly failWrite?: (path: string) => boolean;
  /** 阶段注入：抛错模拟 ENOSPC/中断/崩溃；不抛错时记录顺序用于原子性验证。 */
  readonly writeHook?: (stage: WriteStage, path: string) => void;
  /** 强制单次 writeSync 的最大字节数，用于验证短写循环。 */
  readonly maxWriteChunk?: number;
  /** 在 lstat 快照与 open 之间注入替换，验证 fd inode/mount 一致性校验。 */
  readonly openRaceHook?: (stage: OpenRaceStage, path: string) => void;
  /** 进程生成注入，保证取消/输出测试不依赖真实平台语义。 */
  readonly spawn?: SpawnImpl;
  /** 统一进程 seam：shell 与插件 worker 共用同一 launcher 实现。spawn 显式提供时优先生效。 */
  readonly launcher?: ProcessLauncher;
  readonly now?: () => number;
  /** 取消后等待进程树退出的默认宽限期；0 表示立即判定。 */
  readonly terminationGraceMs?: number;
  /** 能力覆盖：仅用于接入真实执行器时声明 shell 等能力，缺省按 profile 诚实报告。 */
  readonly operations?: Partial<Record<OperationName, LayerState>>;
}

export interface SpawnedProcess {
  readonly pid: number | undefined;
  cancel(): Promise<void>;
  readonly exited: Promise<number>;
}

export type OutputSink = (kind: "stdout" | "stderr", chunk: string) => void;

export interface SpawnOptions {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly maxOutputBytes?: number;
  readonly maxCpuMs?: number;
  readonly maxRuntimeMs?: number;
}

export type SpawnImpl = (
  argv: readonly string[],
  options: SpawnOptions,
  sink: OutputSink
) => SpawnedProcess;


