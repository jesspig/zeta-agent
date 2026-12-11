import type { ComponentRegistry } from "./registry";

export interface FileSignature {
  readonly path: string;
  readonly digest: string;
}

export type FileReader = (path: string) => string | Uint8Array | undefined;

export interface ImportGraph {
  readonly nodes: readonly string[];
  readonly edges: Readonly<Record<string, readonly string[]>>;
}

export interface GraphAnalysis {
  readonly accepted: readonly string[];
  readonly declined: readonly string[];
  readonly partitions: readonly (readonly string[])[];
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
  readonly code?: string;
}

export interface UnitInstance {
  readonly artifact: string;
  readonly value: unknown;
}

export interface HmrState {
  readonly unit: HmrUnit;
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
  readonly apply: (
    unit: HmrUnit,
    instance: UnitInstance,
    replace?: () => void
  ) => void | Promise<void>;
  readonly classify?: (unit: HmrUnit, changed: readonly string[]) => SkipReason | undefined;
  readonly critical?: readonly string[];
  readonly shadowApply?: (unit: HmrUnit, instance: UnitInstance) => void | Promise<void>;
  readonly compensate?: (unit: HmrUnit, previous: HmrState | undefined) => void | Promise<void>;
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
  notifyFile(file: string): void;
  flush(): Promise<HmrResult>;
  ready(): Promise<void>;
  failed(): readonly string[];
  errors(): readonly unknown[];
  stateOf(id: string): HmrState | undefined;
  revisionOf(id: string): number;
  analysis(): GraphAnalysis;
  graph(): ImportGraph;
  readonly closed: boolean;
  close(): void;
}
