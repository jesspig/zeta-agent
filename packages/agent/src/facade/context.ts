/**
 * 显式装配上下文：createAgent 的各职责阶段只通过这个 per-agent 对象共享状态。
 * 字段由阶段按原初始化顺序填齐；不引入任何模块级可变单例。
 */
import { aggregateUsage, createEventStream, createInitialState, DEFAULT_PLUGIN_REALM, type AgentMessage, type EventStream } from "@zeta-agent/agent-framework";
import type { ApprovalBroker } from "../plugins/permissions/approval";
import { createSharedApproval } from "../assembly/control-plane";
import type { DecisionEnvelope } from "./permission";
import type { CapabilityReportMap } from "@zeta-agent/capabilities/probe";
import type { SessionStore } from "../session/store";
import type { TenantScope } from "../tenant/governance";
import { resolveAssemblyProfile } from "../assembly/builtins";
import { defaultSecurityBackend } from "./plugin-review";
import { createContributionContext } from "./contribution-context";
import { resolveStructuredBackend } from "@zeta-agent/security";
import { replayCommittedTranscript, projectionMessages, type RestoredTranscript } from "./transcript";
import { DEFAULT_EMISSION_TOOLS, defaultPermissionPolicy } from "./assembly";
import type { AgentOptions } from "./types.agent";
import type { AgentStreamFn } from "./types.stream";

interface SpanCollectorHandle {
  spans(): readonly import('@zeta-agent/observability').OtlpSpan[];
  flush(): Promise<void>;
  dispose(): void;
}

export function createAgentContext(options: AgentOptions) {
  const tenantScope = options.tenantScope;
  const activeSessionStore: SessionStore | undefined = tenantScope?.sessionStore ?? options.sessionStore;
  const restoredTranscript: RestoredTranscript = activeSessionStore === undefined
    ? { messages: [] as readonly AgentMessage[], systemPrompt: "", declaredTools: undefined as readonly string[] | undefined }
    : replayCommittedTranscript(projectionMessages(activeSessionStore));
  const restoredUsage = aggregateUsage(restoredTranscript.messages);
  const stream: EventStream = createEventStream(createInitialState({
    messages: restoredTranscript.messages,
    systemPrompt: restoredTranscript.systemPrompt,
    ...(restoredUsage === undefined ? {} : { usage: restoredUsage }),
    ...(typeof restoredUsage?.durationMs === "number" ? { durationMs: restoredUsage.durationMs } : {}),
    ...(typeof restoredUsage?.responseId === "string" ? { responseId: restoredUsage.responseId } : {}),
  }));
  // 单一 writer：agent_end 只含本次 newMessages；重绑定 store 时无需重建订阅者。
  stream.subscribe(async (event) => {
    if (event.type !== "agent_end") return;
    const store = ctx.activeSessionStore;
    if (store === undefined) return;
    for (const item of event.messages) await store.append(item);
  });
  const baseStreamFn: AgentStreamFn | undefined = tenantScope?.streamFn ?? options.streamFn;
  const allowedDirectories = options.allowedDirectories ?? [];
  const backendProfile = options.backendProfile ?? "local-safe";
  const securityBackend = options.securityBackend ?? defaultSecurityBackend(allowedDirectories, backendProfile);
  const structuredBackend = options.structuredBackend ?? resolveStructuredBackend(securityBackend, allowedDirectories);
  // broker 只由 control-plane 工厂创建；显式注入时 facade 与 RPC 复用同一实例。
  const approvalBroker: ApprovalBroker = options.approvalBroker ?? createSharedApproval(options.approvalChannel ?? options.confirmChannel);
  const emissionPolicy = options.emissionPolicy ?? "withhold";
  const baseEmissionTools = options.emissionTools ?? (emissionPolicy === "direct" ? [] : DEFAULT_EMISSION_TOOLS);

  const contributionRealm = tenantScope?.realm ?? DEFAULT_PLUGIN_REALM;
  const contributionContext = createContributionContext(contributionRealm);

  const ctx = {
    options,
    tenantScope,
    activeSessionStore,
    restoredTranscript,
    stream,
    baseStreamFn,
    reasoningEffort: options.reasoningEffort as string | undefined,
    allowTextToolMarkers: options.allowTextToolMarkers === true,
    includeBuiltins: options.includeBuiltins !== false,
    plugins: options.plugins ?? [],
    allowedDirectories,
    backendProfile,
    securityBackend,
    structuredBackend,
    assemblyProfile: resolveAssemblyProfile(options.assemblyProfile),
    capabilityReports: (options.capabilityReports ?? {}) as CapabilityReportMap,
    capabilityDiagnostics: undefined as unknown as readonly import('../assembly/manifest').CapabilityDiagnostic[],
    nextApprovalId: undefined as any,
    recomputeEmissionTools: undefined as any,
    usesDefaultEffects: undefined as any,
    durableEffects: undefined as any,
    isEmissionTool: undefined as any,
    egressPolicy: undefined as any,
    egressResolver: undefined as import("@zeta-agent/security").DnsResolver | undefined,
    egressTransport: undefined as import("@zeta-agent/security").EgressTransport | undefined,
    egressRequirePinnedAddress: false as boolean,
    socketSink: undefined as any,
    auditSink: undefined as any,
    closeAuditSink: undefined as any,
    failedEmissionReceipts: undefined as unknown as import('../plugins/effects/durable').Receipt[],
    recordAudit: undefined as unknown as (toolName: string, argsDigest: string, decision: string, resultDigest: string, causalId: string) => void,
    compactionBudget: undefined as unknown as import('@zeta-agent/agent-framework').CompactionBudget | undefined,
    compaction: undefined as unknown as import('./types.agent').AgentCompactionHandle | undefined,
    persistCompaction: undefined as unknown as (lineages: readonly import('@zeta-agent/agent-framework').CompactionLineage[]) => Promise<void>,
    emitCompaction: undefined as unknown as (event: import('@zeta-agent/agent-framework').CompactionEvent) => Promise<void>,
    resolveApproval: undefined as unknown as (request: import("../plugins/permissions/approval").ApprovalRequest, signal?: AbortSignal) => Promise<import("../plugins/permissions/approval").ApprovalDecision>,
    decisions: new Map<string, DecisionEnvelope>(),
    decisionByDigest: new Map<string, DecisionEnvelope>(),
    /** 发射意图的裁决在 enqueue 时保存，commit 派发直接复用，绝不二次审批。 */
    emissionDecisions: new Map<string, DecisionEnvelope>(),
    decisionEnvelopes: undefined as unknown as () => readonly DecisionEnvelope[],
    decisionSeq: 0,
    nextDecisionId: undefined as unknown as () => string,
    localFinalization: undefined as any,
    toolDefinitions: undefined as unknown as import('../tools/builtins').ToolDefinition[],
    contributions: undefined as unknown as readonly import('@zeta-agent/agent-framework').PluginContribution[],
    serviceNames: undefined as any,
    assembly: undefined as any,
    toolNamesForPrompt: undefined as any,
    resolveSystemPrompt: undefined as unknown as () => string,
    logger: undefined as any,
    effectBridge: undefined as any,
    observabilityService: undefined as any,
    fiberLogger: undefined as any,
    observedContext: undefined as any,
    spanExporter: undefined as any,
    spanSpool: undefined as any,
    spanPipeline: undefined as any,
    spanCollector: undefined as unknown as SpanCollectorHandle | undefined,
    activeRun: undefined as any,
    contributionContext,
    pluginTools: undefined as any,
    pluginToolsRegistry: undefined as any,
    declaredLoadoutRegistry: undefined as any,
    declaredLoadout: undefined as any,
    pluginManager: undefined as unknown as import('@zeta-agent/agent-framework').AgentPluginManager,
    events: undefined as any,
    dispatchScope: undefined as unknown as import('node:async_hooks').AsyncLocalStorage<import('./plugin-contributions').DispatchScope>,
    hotGenerations: undefined as unknown as Map<string, import('./plugin-contributions').HotGenerationState>,
    scopedHooks: undefined as any,
    hookRun: undefined as unknown as (<I>(chain: string, input: I, signal?: AbortSignal, options?: { readonly failClosed?: boolean; readonly reverse?: boolean }) => Promise<I>),
    hookRunEach: undefined as unknown as (<I>(chain: string, input: I, signal: AbortSignal | undefined, visit: (value: unknown, entry: import("@zeta-agent/agent-framework").HookEntry<I>) => void | Promise<void>) => Promise<void>),
    disposeGeneration: undefined as any,
    retireIfIdle: undefined as any,
    captureScope: undefined as any,
    releaseScope: undefined as any,
    withScope: undefined as any,
    inbox: undefined as unknown as import('@zeta-agent/agent-framework').Inbox,
    nextHookName: undefined as any,
    registerHook: undefined as unknown as (<I>(chain: string, fn: (input: I, signal?: AbortSignal) => unknown | Promise<unknown>, hookOptions?: { readonly priority?: number; readonly before?: readonly string[] }, name?: string) => import("@zeta-agent/framework").Disposer),
    pollQueueSources: undefined as any,
    addDisposer: undefined as any,
    registerToolEntry: undefined as any,
    installationContributionDisposers: undefined as any,
    pluginTracking: undefined as any,
    contributionExecutors: undefined as any,
    contributionHost: undefined as any,
    pluginPolicy: undefined as any,
    sectionRegistry: undefined as unknown as import('@zeta-agent/agent-framework').PluginRegistry<{ readonly text: string }>,
    wrapRegistry: undefined as unknown as import('@zeta-agent/agent-framework').PluginRegistry<any>,
    taskRegistry: undefined as unknown as import('@zeta-agent/agent-framework').PluginRegistry<any>,
    serviceRegistry: undefined as unknown as import('@zeta-agent/agent-framework').PluginRegistry<unknown>,
    pluginInstallations: undefined as unknown as import('./types.plugin').PluginInstallation[],
    pluginReviews: undefined as any,
    providerBroker: undefined as any,
    brokerRegistrations: undefined as any,
    pluginProviderFn: undefined as any,
    pluginProviderRegistration: undefined as any,
    activeStreamFn: undefined as any,
    toolNamesSnapshot: undefined as any,
    activeToolNamesSnapshot: undefined as any,
    declaredToolNames: undefined as any,
    rebindSessionStore: undefined as any,
    toolLeases: undefined as any,
    emissionSlots: undefined as any,
    committed: undefined as any,
    auditTool: undefined as any,
    descriptorFor: undefined as any,
    runToolDescriptors: undefined as any,
    pipelineRegistry: undefined as any,
    publisher: undefined as any,
    before: undefined as any,
    after: undefined as any,
    toolContext: undefined as any,
    activePipeline: undefined as any,
    api: undefined as any,
    providerToolSchemas: undefined as any,
    startRun: undefined as any,
    executeRun: undefined as any,
    toSnapshots: undefined as any,
    drainLeases: undefined as any,
    serviceSlotsOf: undefined as any,
    hotSwapPlugin: undefined as any,
    revertHotPlugin: undefined as any,
    /** 单一权限来源：gate/policy/stage/bypass 一并交给 authorizeToolCall，不再多注入分叉。 */
    permission: {
      gate: options.permissionGate,
      policy: options.permissionPolicy ?? (options.emissionTools === undefined && emissionPolicy !== "direct"
        ? defaultPermissionPolicy(baseEmissionTools)
        : undefined),
      stage: options.permissionStage ?? "plan",
      bypass: options.permissionBypass === true,
    },
    confirmChannel: options.confirmChannel,
    approvalBroker,
    approvalSeq: 0,
    runToolSeq: 0,
    emissionPolicy,
    baseEmissionTools,
    pluginEmissionRefs: new Map<string, number>(),
    emissionTools: new Set(baseEmissionTools),
    activeSignal: undefined as AbortSignal | undefined,
    dispatchingEmission: false,
    injectedEffects: tenantScope?.durableEffects ?? options.durableEffects,
    credentialVault: options.credentialVault,
    secretBroker: options.secretBroker,
    credentialBoundary: options.credentialBoundary,
    auditTransport: options.auditTransport ?? "memory",
    auditEndpoint: options.auditEndpoint,
    auditClosed: false,
    compactionOptions: options.compaction,
    persistedLineageCount: 0,
    observabilityExported: false,
    aborted: false,
    disposed: false,
    disposal: undefined as Promise<void> | undefined,
    generation: 0,
    lastTurnHadNativeTools: false,
    lastRunMessages: [] as readonly AgentMessage[],
    lastRunError: undefined as { readonly code: string; readonly message: string } | undefined,
    hookSequence: 0,
    sectionSequence: 0,
    pluginGeneration: 0,
    providerId: options.provider as string | undefined,
    modelRef: options.model as string | undefined,
    BASE_PROVIDER: "base",
    PLUGIN_PROVIDER: "plugin",
    commitPromise: undefined as any,
    defaultRealm: undefined as unknown as symbol,
  };
  return ctx;
}

export type AgentContext = ReturnType<typeof createAgentContext>;
