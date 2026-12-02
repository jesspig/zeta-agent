// 只重导出稳定契约：core types、context/fiber、objects、loader、typed events、teardown 断言与 observability adapter。
export { assertNoResidue, assertQuiescent, observeDispose, observeQuiescence } from "./assertions";
export type { DisposeObservation, PollOptions, QuiescenceReport, Snapshot, SnapshotValue } from "./assertions";
export type { CoeffectKey, Component, Disposer, Effect, EffectCallback, EffectIterator, EffectMeta, EffectObserver, ExecuteFn, FiberContext, FiberId, Impl, LifecycleState, OperationSet, ProvideOptions, View } from "./types";
export { AdmissionError, BackpressureError, ContractError, ObjectReleasedError, ObjectTimeoutError, PeerClosedError, StaleDeltaError, acceptVersion, admission, adopt, applyImmutable, assertAdmitted, assertContract, assertFingerprint, baseline, canonicalString, classifyObjectError, computeFingerprint, createHost, createJobRunner, createJsonCodec, createObjectTelemetry, createReference, createRollout, decideAdmission, defineContract, defineDocument, defineFacet, derive, evolve, evolveContract, grantFor, hashValue, ipcLinkPair, isContract, isFactoryResult, liveQuery, memoryLinkPair, nativeWatch, openDocument, openSqliteStore, openStore, prepare, track, transactDocuments, wsLinkPair } from "./objects";
export type { AdmissionContext, AdmissionDecision, AdmissionDenyReason, AdmissionPolicy, Baseline, BaselineOptions, Codec, CommitContext, CommitRecord, CommitWriteView, Contract, ContractFailureReason, ContractSpec, Delta, DeltaOp, Derived, DocumentDef, DocumentHandle, DocumentSpec, EvolutionSpec, Facet, FacetHost, FacetOptions, FacetSelf, Host, HostOptions, JobContext, JobHandler, JobOptions, JobRecord, JobRunner, JobStatus, Link, LinkOptions, LiveQuery, LoadReport, LoadedFacet, ObjectErrorClass, ObjectEvent, ObjectEventKind, ObjectFactory, ObjectFactoryResult, ObjectFactoryResultLike, ObjectGrant, ObjectOrigin, ObjectPrincipal, ObjectTelemetry, PathSegment, PendingDelta, Receipt, RecoveryReport, Reference, ReferenceHandle, ReferenceSnapshot, ReferenceState, ReloadOptions, ReloadReport, RichLink, RolloutController, RolloutHost, RolloutOptions, RolloutPhase, RolloutReport, ServeOptions, SqliteStore, SqliteStoreOptions, StaleReason, Store, StoreFaults, StoreOptions, Table, Tracker, Tx, WireFrame, WorkLease, WsLinkOptions } from "./objects";
export { DEFAULT_EXTENSION_POLICY, reviewExtension } from "./loader/extension-policy";
export type { ExtensionDecision, ExtensionOrigin, ExtensionPolicy, ExtensionReview, ExtensionSource } from "./loader/extension-policy";
export { createPluginTransaction, identityDisposer } from "./loader/plugin-transaction";
export type { CommitHandlers, CommitResult, PluginInstallRecord, PluginTransaction, PluginTransactionOptions, StageInput, StageMeta, StagedEntry, StagedInstallable, ValidateRule, ValidationIssue } from "./loader/plugin-transaction";
export { analyzeGraph, buildImportGraph, closureDigest, closureOf, createHmrController, createHmrQueue, detectCycles, digestText, normalizePath, parseImports, runExclusive, signFile, snapshotAndBackup } from "./loader/hmr";
export type { BuildArtifact, FileReader, FileSignature, GraphAnalysis, HmrController, HmrControllerOptions, HmrDetailEntry, HmrQueue, HmrResult, HmrState, HmrStatus, HmrUnit, ImportGraph, SkipReason, SnapshotBackup, UnitInstance, UnitSnapshot } from "./loader/hmr";
export { createComponentRegistry } from "./loader/registry";
export type { ComponentNode, ComponentRegistry, RegisterOptions } from "./loader/registry";

export {
  CONTEXT_DISPOSED,
  contribute,
  createContext,
  createCompatAccessor,
  createView,
  defineComponent,
  defineKey,
  defineRegistry,
  notify,
  on,
  resolveRegistry,
  use,
  VERSION_MISMATCH,
} from "./context";
export type {
  ComponentSpec,
  Context,
  ContextFiber,
  KeyOptions,
  Registry,
  RegistryOptions,
} from "./context";

export { createEventBus, type EventBusOptions } from "./events";
export type {
  DispatchOptions,
  EventBus,
  EventName,
  Events,
  Listener,
  WaterfallListener,
} from "./events";

export {
  createEffectBridge,
  createLogger,
  getActiveEffectBridge,
  redact,
  resolveLogSink,
  setActiveEffectBridge,
  spansFromEffectMeta,
} from "./observability";
export type {
  EffectBridge,
  FileSink,
  FiberLogger,
  LogLevel,
  LogMessage,
  Logger,
  LoggerOptions,
  LogSink,
  OtlpExporter,
  RedactRule,
  SinkOptions,
  SinkResolution,
  Span,
} from "./observability";
export { LogKey, MetricsKey, TraceKey, createNoopLog, createNoopMetrics, createNoopTrace, defineServicePlugin } from "./service-plugin";
export type { ExportOptions, LogService, MetricsService, ObservabilityInstallApi, ServicePlugin, ServicePluginDefinition, TraceService, defineServicePluginOptions } from "./service-plugin";
