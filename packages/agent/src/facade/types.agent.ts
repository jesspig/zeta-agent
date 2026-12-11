import type {
  AgentMessage,
  AgentPlugin,
  AgentPluginManager,
  AgentState,
  AgentListener,
  CoreContextLike,
  EffectMeta,
  InboxMessage,
  QueueMode,
  QueueTarget,
  SessionSurface,
  WorkspaceStore,
  Offloader,
} from "@zeta-agent/agent-framework";
import type { BudgetTracker, CompactionBudget, CompactionEvent, CompactionMode } from "@zeta-agent/agent-framework";
import type { Disposer, ExtensionPolicy } from "@zeta-agent/framework";
import type {
  EffectBridge,
  Logger,
  LoggerOptions,
  OtlpSpan,
  SinkOptions,
  SinkResolution,
  SpanExporter,
} from "@zeta-agent/observability";
import type {
  AuditSink,
  BackendProfile,
  CredentialBoundaryRef,
  CredentialVault,
  DnsResolver,
  EgressPolicy,
  EgressTarget,
  EgressTransport,
  ExecutionBackend,
  FinalizedState,
  SecretBroker,
  StructuredExecutionBackend,
} from "@zeta-agent/security";
import type { PermissionGate } from "../plugins/permissions/guard";
import type { ApprovalBroker, ApprovalChannel } from "../plugins/permissions/approval";
import type { PermissionPolicy } from "../plugins/permissions/policy";
import type { DurableEffects, Receipt } from "../plugins/effects/durable";
import type { DecisionEnvelope } from "./permission";
import type { ToolDefinition, ToolResourceLimits } from "../tools/builtins";
import type { ProviderBroker, ProviderRegistrationOptions } from "../providers/broker";
import type { CapabilityReportMap } from "@zeta-agent/capabilities/probe";
import type { AssemblyProfile } from "../assembly/builtins";
import type { CapabilityDiagnostic } from "../assembly/manifest";
import type { SessionStore } from "../session/store";
import type { TenantScope } from "../tenant/governance";
import type { AgentProviderConfig, AgentStreamFn, AgentToolCall, AgentToolSchema, ToolFailure } from "./types.stream";
import type { PluginApiSurface, PluginInstallation, PluginReviewRecord, ContributionSnapshot, HotPluginGeneration } from "./types.plugin";

export interface AuditFinalization {
  readonly configured: boolean;
  readonly finalized: FinalizedState | "not-configured";
  readonly path?: string;
  readonly entries: number;
  readonly verified: boolean;
}

export interface ConfirmRequest {
  readonly stage: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly reason?: string;
}

export interface ConfirmChannel {
  confirm(request: ConfirmRequest): Promise<boolean>;
}

export interface AgentOptions {
  readonly streamFn?: AgentStreamFn;
  readonly plugins?: readonly AgentPlugin[];
  readonly pluginManager?: AgentPluginManager;
  readonly pluginPolicy?: ExtensionPolicy;
  readonly includeBuiltins?: boolean;
  readonly securityBackend?: ExecutionBackend;
  readonly backendProfile?: BackendProfile;
  readonly assemblyProfile?: AssemblyProfile;
  readonly capabilityReports?: CapabilityReportMap;
  readonly services?: readonly string[];
  readonly structuredBackend?: StructuredExecutionBackend;
  readonly observability?: LoggerOptions;
  readonly effectBridge?: EffectBridge;
  readonly observabilitySpans?: boolean;
  readonly otlpTracesEndpoint?: string;
  readonly spanExporter?: SpanExporter;
  readonly telemetryQueueSize?: number;
  readonly telemetryBatchSize?: number;
  readonly telemetryMaxAttempts?: number;
  readonly telemetrySpoolPath?: string;
  readonly coreContext?: CoreContextLike;
  readonly allowedDirectories?: readonly string[];
  readonly systemPrompt?: string | (() => string);
  readonly reasoningEffort?: string;
  readonly allowTextToolMarkers?: boolean;
  readonly permissionGate?: PermissionGate;
  readonly permissionStage?: string;
  readonly confirmChannel?: ConfirmChannel;
  readonly emissionPolicy?: "withhold" | "direct";
  readonly durableEffects?: DurableEffects;
  readonly egressPolicy?: EgressPolicy;
  readonly egressResolver?: DnsResolver;
  readonly egressTransport?: EgressTransport;
  readonly egressRequirePinnedAddress?: boolean;
  readonly egressProduction?: boolean;
  readonly egressTarget?: EgressTarget;
  readonly toolLimits?: ToolResourceLimits;
  readonly shellLimits?: {
    readonly maxOutputBytes?: number;
    readonly maxCpuMs?: number;
    readonly maxRuntimeMs?: number;
  };
  readonly emissionTools?: readonly string[];
  readonly credentialVault?: CredentialVault;
  readonly secretBroker?: SecretBroker;
  readonly credentialBoundary?: CredentialBoundaryRef;
  readonly auditSink?: AuditSink;
  readonly permissionPolicy?: PermissionPolicy;
  readonly approvalChannel?: ApprovalChannel;
  readonly approvalBroker?: ApprovalBroker;
  readonly permissionBypass?: boolean;
  readonly turnBudget?: number;
  readonly toolTimeoutMs?: number;
  readonly toolTimeoutConfirmationMs?: number;
  readonly auditTransport?: "memory" | "socket";
  readonly auditEndpoint?: string;
  readonly auditToken?: string;
  readonly sessionStore?: SessionStore;
  readonly providerBroker?: ProviderBroker;
  readonly provider?: string;
  readonly model?: string;
  readonly tenantScope?: TenantScope;
  readonly compaction?: AgentCompactionOptions;
}

export interface AgentCompactionOptions {
  readonly budget: CompactionBudget;
  readonly mode?: CompactionMode;
  readonly surface?: SessionSurface;
  readonly offloader?: Offloader;
  readonly workspaceStore?: WorkspaceStore;
  readonly workspaceStorePath?: string;
  readonly maxOutputBytes?: number;
  readonly emit?: (event: CompactionEvent) => void | Promise<void>;
}

export interface AgentCompactionHandle {
  readonly surface: SessionSurface;
  readonly offloader: Offloader;
  readonly budgetTracker: BudgetTracker;
}

export interface Agent extends PluginApiSurface {
  prompt(text: string, signal?: AbortSignal): Promise<import("./types.stream").RunResult>;
  continue(signal?: AbortSignal): Promise<import("./types.stream").RunResult>;
  steer(message: AgentMessage): void;
  followUp(message: AgentMessage): void;
  inject(message: AgentMessage): InboxMessage;
  setQueueMode(mode: QueueMode): void;
  getQueueMode(): QueueMode;
  queueSize(target: QueueTarget): number;
  subscribe(listener: AgentListener): Disposer;
  abort(): void;
  reset(): void;
  dispose(): Promise<void>;
  closeAdmission(): void;
  readonly disposed: boolean;
  readonly activeLeaseCount: number;
  decisionEnvelopes(): readonly DecisionEnvelope[];
  hotSwapPlugin(id: string, plugin: AgentPlugin): HotPluginGeneration;
  revertHotPlugin(generation: HotPluginGeneration): void;
  readonly hotPluginGenerations: readonly HotPluginGeneration[];
  waitForIdle(): Promise<void>;
  runTool(call: AgentToolCall): Promise<ToolFailure>;
  emitEffect(meta: EffectMeta): void;
  spans(): readonly OtlpSpan[];
  resolveLogSink(options: SinkOptions): SinkResolution;
  readonly observability: {
    export(options: { readonly format: "otlp" | "file"; readonly endpoint?: string; readonly redact?: boolean }): () => void;
    readonly installed: boolean;
  };
  readonly api: PluginApiSurface;
  readonly logger: Logger;
  readonly aborted: boolean;
  readonly state: AgentState;
  readonly toolNames: readonly string[];
  readonly toolDefinitions: readonly ToolDefinition[];
  readonly assembly: readonly string[];
  readonly assemblyProfile: AssemblyProfile;
  readonly capabilityReports: CapabilityReportMap;
  readonly capabilityDiagnostics: readonly CapabilityDiagnostic[];
  readonly activeToolNames: readonly string[];
  readonly reasoningEffort: string | undefined;
  setReasoningEffort(effort: string | undefined): void;
  emissionReceipts(): readonly Receipt[];
  finalizeAudit(revision: number): AuditFinalization;
  finalizeAuditAsync(revision: number): Promise<AuditFinalization>;
  closeAudit(): Promise<void>;
  createProviderStreamFn(config: AgentProviderConfig, fetchImpl?: typeof fetch): AgentStreamFn;
  readonly providerBroker: ProviderBroker | undefined;
  registerProvider(id: string, streamFn: AgentStreamFn, options?: ProviderRegistrationOptions): Disposer;
  unregisterProvider(id: string): void;
  setProviderRoutes(routes: Readonly<Record<string, readonly string[]>>): void;
  setProviderFallback(providerIds: readonly string[]): void;
  setProvider(id: string | undefined): void;
  setModel(model: string | undefined): void;
  readonly usageSummary: UsageSummary;
  lastRunUsage(): UsageSummary;
  attachSessionStore(store: SessionStore): void;
  resumeSession(frameId: string): void;
  forkSession(fromId?: string): Promise<SessionStore>;
  truncateSession(frameId: string): Promise<SessionStore>;
  readonly sessionStore: SessionStore | undefined;
  readonly compaction: AgentCompactionHandle | undefined;
  readonly tenantScope: TenantScope | undefined;
  readonly pluginInstallations: readonly PluginInstallation[];
  readonly pluginReviews: readonly PluginReviewRecord[];
  readonly pluginSections: readonly ContributionSnapshot[];
  readonly pluginWraps: readonly ContributionSnapshot[];
  readonly pluginTasks: readonly ContributionSnapshot[];
  readonly pluginServices: readonly ContributionSnapshot[];
  readonly pluginGeneration: number;
  resolveService(name: string, realm?: symbol): unknown;
  runTask(name: string, realm?: symbol): Promise<void>;
  providerToolSchemas(): readonly AgentToolSchema[];
}

export interface UsageSummary {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly durationMs: number;
  readonly responseId?: string;
  readonly requests: number;
  readonly errors: number;
}
