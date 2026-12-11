import { type ProcessLauncher } from "@zeta-agent/process";

import { type LayerState, type NodePlatform, type OperationName } from "./backend";

export type WriteStage =
  | "precheck"
  | "temp-opened"
  | "temp-writing"
  | "temp-synced"
  | "before-rename"
  | "renamed"
  | "dir-fsync"
  | "complete";

export type OpenRaceStage = "after-lstat-before-open" | "after-open";

export interface LocalSafeBackendOptions {
  readonly name?: string;
  readonly allowedDirectories?: readonly string[];
  readonly platform?: NodePlatform;
  readonly failWrite?: (path: string) => boolean;
  readonly writeHook?: (stage: WriteStage, path: string) => void;
  readonly maxWriteChunk?: number;
  readonly openRaceHook?: (stage: OpenRaceStage, path: string) => void;
  readonly spawn?: SpawnImpl;
  readonly launcher?: ProcessLauncher;
  readonly now?: () => number;
  readonly terminationGraceMs?: number;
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


