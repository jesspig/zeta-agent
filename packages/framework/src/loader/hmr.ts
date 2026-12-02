// HMR facade 入口：保持原有导出路径与行为，实现按职责拆分到相邻模块。
export {
  analyzeGraph,
  buildImportGraph,
  closureDigest,
  closureOf,
  detectCycles,
  digestText,
  normalizePath,
  parseImports,
  signFile,
} from "./hmr-graph";
export { createHmrQueue, runExclusive, snapshotAndBackup } from "./hmr-queue";
export { createHmrController } from "./hmr-controller";
export type {
  BuildArtifact,
  FileReader,
  FileSignature,
  GraphAnalysis,
  HmrController,
  HmrControllerOptions,
  HmrDetailEntry,
  HmrQueue,
  HmrResult,
  HmrState,
  HmrStatus,
  HmrUnit,
  ImportGraph,
  SkipReason,
  SnapshotBackup,
  UnitInstance,
  UnitSnapshot,
} from "./hmr-types";
