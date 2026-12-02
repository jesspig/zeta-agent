export { DEFAULT_EXTENSION_POLICY, reviewExtension } from "./extension-policy";
export type { ExtensionDecision, ExtensionOrigin, ExtensionPolicy, ExtensionReview, ExtensionSource } from "./extension-policy";
export { createPluginTransaction, identityDisposer } from "./plugin-transaction";
export type { CommitHandlers, CommitResult, PluginInstallRecord, PluginTransaction, PluginTransactionOptions, StageInput, StageMeta, StagedEntry, StagedInstallable, ValidateRule, ValidationIssue } from "./plugin-transaction";
export { analyzeGraph, buildImportGraph, closureDigest, closureOf, createHmrController, createHmrQueue, detectCycles, digestText, normalizePath, parseImports, runExclusive, signFile, snapshotAndBackup } from "./hmr";
export type { BuildArtifact, FileReader, FileSignature, GraphAnalysis, HmrController, HmrControllerOptions, HmrDetailEntry, HmrQueue, HmrResult, HmrState, HmrStatus, HmrUnit, ImportGraph, SkipReason, SnapshotBackup, UnitInstance, UnitSnapshot } from "./hmr";
export { createComponentRegistry } from "./registry";
export type { ComponentNode, ComponentRegistry, RegisterOptions, RegistryOptions } from "./registry";
