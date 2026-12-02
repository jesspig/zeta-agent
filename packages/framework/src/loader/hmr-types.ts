import type { ComponentRegistry } from "./registry";

export interface FileSignature {
  readonly path: string;
  readonly digest: string;
}

export type FileReader = (path: string) => string | Uint8Array | undefined;

export interface ImportGraph {
  readonly nodes: readonly string[];
  /** file → 它直接导入的局部文件（已规范化）。 */
  readonly edges: Readonly<Record<string, readonly string[]>>;
}

export interface GraphAnalysis {
  /** 变更被 accept 边界吸收的模块。 */
  readonly accepted: readonly string[];
  /** 没有 accept 边界、需向上传播的模块。 */
  readonly declined: readonly string[];
  /** 共享变更模块的连通 unit 分组（unit id）。 */
  readonly partitions: readonly (readonly string[])[];
  /** 当前 import graph 的环；每次事务重建后重新计算。 */
  readonly cycles: readonly (readonly string[])[];
}

export type HmrStatus = "ACTIVE" | "FAILED";
export type SkipReason =
  | "host-module"
  | "native-addon"
  | "ambiguous-import"
  | "ambiguous-export"
  | "signature-mismatch";

export interface HmrUnit {
  readonly id: string;
  readonly entry: string;
  readonly accepts?: readonly string[];
}

export interface BuildArtifact {
  readonly id: string;
  readonly digest: string;
  readonly version: number;
  /** 内容寻址产物代码；data URL 求值器使用，其他构建器可忽略。 */
  readonly code?: string;
}

export interface UnitInstance {
  readonly artifact: string;
  readonly value: unknown;
}

export interface HmrState {
  readonly unit: HmrUnit;
  /** 同 fiber 原地 replace 的版本号（保留 uid/parent/config）。 */
  readonly revision: number;
  readonly digest: string;
  readonly artifact: BuildArtifact;
  readonly instance: UnitInstance;
  readonly status: HmrStatus;
  readonly error?: unknown;
}

export interface HmrDetailEntry {
  readonly id: string;
  readonly reason?: SkipReason;
  readonly error?: unknown;
}

export interface HmrResult {
  readonly settled: string[];
  /** digest 未变、复用旧求值对象，未调用 build/evaluate。 */
  readonly reused: string[];
  readonly aborted: string[];
  readonly skipped: string[];
  readonly retried: string[];
  readonly detail: {
    readonly settled: HmrDetailEntry[];
    readonly reused: HmrDetailEntry[];
    readonly aborted: HmrDetailEntry[];
    readonly skipped: HmrDetailEntry[];
  };
}

export interface UnitSnapshot {
  readonly id: string;
  readonly state: HmrState | undefined;
  readonly revision: number;
}

export interface SnapshotBackup {
  restore(ids: readonly string[]): void;
}

export interface HmrQueue {
  run<T>(fn: () => T | Promise<T>): Promise<T>;
  ready(): Promise<void>;
}

export interface HmrControllerOptions {
  readonly root: string;
  readonly units: readonly HmrUnit[];
  readonly readFile: FileReader;
  readonly build: (unit: HmrUnit, version: number, digest: string) => BuildArtifact | Promise<BuildArtifact>;
  readonly evaluate: (artifact: BuildArtifact) => UnitInstance | Promise<UnitInstance>;
  /** replace 由 controller 在 registry 中真实执行；apply 可用第三个参数重复触发同一替换。 */
  readonly apply: (
    unit: HmrUnit,
    instance: UnitInstance,
    replace?: () => void
  ) => void | Promise<void>;
  readonly classify?: (unit: HmrUnit, changed: readonly string[]) => SkipReason | undefined;
  /** critical root：apply 前先 shadow-apply，失败触发 compensate。 */
  readonly critical?: readonly string[];
  readonly shadowApply?: (unit: HmrUnit, instance: UnitInstance) => void | Promise<void>;
  readonly compensate?: (unit: HmrUnit, previous: HmrState | undefined) => void | Promise<void>;
  /** 真实 component registry：replace 保留 uid/parent/config，revision 递增。 */
  readonly registry?: ComponentRegistry<any>;
  readonly componentOf?: (unit: HmrUnit) => unknown;
  readonly replacementOf?: (unit: HmrUnit, instance: UnitInstance) => unknown;
  readonly auto?: boolean;
  readonly debounceMs?: number;
  readonly onError?: (error: unknown) => void;
}

export interface HmrController {
  readonly root: string;
  readonly strategy: "closure-digest-connected-unit";
  markDirty(files: readonly string[]): void;
  markDirtySigned(signatures: readonly FileSignature[]): void;
  /** auto watcher 入口：登记脏文件并防抖调度；flush 拒绝进入 errors 出口。 */
  notifyFile(file: string): void;
  flush(): Promise<HmrResult>;
  /** readiness barrier：等待本 controller 队列中此前登记的事务全部结束。 */
  ready(): Promise<void>;
  failed(): readonly string[];
  /** 自动调度的 flush 拒绝均落在此，不产生未处理 Promise。 */
  errors(): readonly unknown[];
  stateOf(id: string): HmrState | undefined;
  revisionOf(id: string): number;
  analysis(): GraphAnalysis;
  graph(): ImportGraph;
  /** close 后不再登记文件、不再启动事务；ready() 仍可等待此前在途事务。 */
  readonly closed: boolean;
  close(): void;
}
