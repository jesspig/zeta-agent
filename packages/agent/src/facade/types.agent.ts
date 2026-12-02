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
  StreamFn,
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
  EgressEnforcer,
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
  /** 保留字段以兼容旧调用方；facade 不再自行写旁路文件，socket 模式永远不设置。 */
  readonly path?: string;
  readonly entries: number;
  readonly verified: boolean;
}

/** ASK 决策的确认请求：阶段、工具与参数交给注入方裁决。 */
export interface ConfirmRequest {
  readonly stage: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly reason?: string;
}

/** 兼容确认通道：由 control-plane 显式转换成 broker 的一个 ApprovalChannel，不再形成独立裁决分支。 */
export interface ConfirmChannel {
  confirm(request: ConfirmRequest): Promise<boolean>;
}

export interface AgentOptions {
  readonly streamFn?: AgentStreamFn;
  readonly plugins?: readonly AgentPlugin[];
  readonly pluginManager?: AgentPluginManager;
  /** 不可信扩展的来源/digest/capability 审查策略；缺省禁用不可信扩展。 */
  readonly pluginPolicy?: ExtensionPolicy;
  readonly includeBuiltins?: boolean;
  readonly securityBackend?: ExecutionBackend;
  /** 后端档位：local-safe（默认，真实结构化文件边界）或沙箱档位（未接线时失败关闭）。 */
  readonly backendProfile?: BackendProfile;
  /** 产品 profile：local-safe 默认收敛，local-full 显式 opt-in；只控制暴露范围，不伪造能力。 */
  readonly assemblyProfile?: AssemblyProfile;
  /** 已探测能力报告；createAgent 保持同步，只消费注入的同一份报告，不重复探测。 */
  readonly capabilityReports?: CapabilityReportMap;
  /**
   * 本 agent 实际安装的服务名；由统一装配 manifest 注入。
   * 缺省时按 assemblyProfile 从注册表派生，避免 facade 与 manifest 手写清单漂移。
   */
  readonly services?: readonly string[];
  /** 显式注入结构化后端；优先于 securityBackend 的兼容解析。 */
  readonly structuredBackend?: StructuredExecutionBackend;
  readonly observability?: LoggerOptions;
  readonly effectBridge?: EffectBridge;
  /** 显式开启后为本 agent 注入 per-agent observer，把真实 effect 树转成 span。默认关闭。 */
  readonly observabilitySpans?: boolean;
  /** span 的 OTLP/HTTP 真实 wire endpoint；与 observabilitySpans 一起启用。 */
  readonly otlpTracesEndpoint?: string;
  /** 可注入的 span sink；优先于 otlpTracesEndpoint。 */
  readonly spanExporter?: SpanExporter;
  /** span 遥测队列上限；包含正在持久化与投递的项目。 */
  readonly telemetryQueueSize?: number;
  /** 单个 OTLP trace 请求的最大 span 数。 */
  readonly telemetryBatchSize?: number;
  /** span 投递最大尝试次数；永久错误不会重试。 */
  readonly telemetryMaxAttempts?: number;
  /** 可选 JSONL span spool；启用后先持久化再投递，重启后 at-least-once 重放。 */
  readonly telemetrySpoolPath?: string;
  readonly coreContext?: CoreContextLike;
  readonly allowedDirectories?: readonly string[];
  /** 系统提示词；缺省时注入 cwd/platform/tools 等运行环境信息。 */
  readonly systemPrompt?: string | (() => string);
  /** 初始思考强度档位（可被 setReasoningEffort 修改）。 */
  readonly reasoningEffort?: string;
  /**
   * 是否允许把 assistant 正文中的 @@TOOL:...@@ 文本标记解释为工具调用。
   * 默认 false：生产路径只接受结构化 tool_call，避免引用/回显正文获得工具权限。
   * 仅测试夹具或显式隔离的兼容宿主才应开启。
   */
  readonly allowTextToolMarkers?: boolean;
  /**
   * 可选权限门禁。仅显式注入时，工具执行前才调用 authorize 做按次判定；
   * 不注入时整条路径保持基线行为，与发射策略相互独立。
   */
  readonly permissionGate?: PermissionGate;
  /** 门禁 authorize 使用的阶段名；缺省 "plan"。 */
  readonly permissionStage?: string;
  /**
   * 可选 ASK 确认通道：注入后 ASK 决策经此通道确认；未注入时 ASK 维持 fail-closed（等同拒绝）。
   * DENY 决策不受影响，始终拒绝。
   */
  readonly confirmChannel?: ConfirmChannel;
  /**
   * 发射策略：默认 "withhold"（发射类工具批次内 enqueue、commit 统一派发）；
   * "direct" 是兼容开关，完全绕过 withhold，保持 T-06 之前的直接执行行为。
   */
  readonly emissionPolicy?: "withhold" | "direct";
  /**
   * 可选持久副作用：命中发射工具时改为 enqueue，批次结束后 commit 统一派发。
   * 缺省且策略为 withhold 时，facade 自动创建默认 DurableEffects（dispatcher 调用原始工具执行）。
   */
  readonly durableEffects?: DurableEffects;
  /**
   * egress 门禁：缺省即默认拒绝（无任何 allow 规则）；
   * 对所有工具调用生效，非发射工具的外联目标同样受控。
   */
  readonly egressPolicy?: EgressPolicy;
  /** 生产装配显式注入的 DNS resolver：解析结果会绑定到实际连接，不接受恒等默认。 */
  readonly egressResolver?: DnsResolver;
  /** 生产装配显式注入的平台强制层；缺省由策略 enforcer 兜底。 */
  readonly egressEnforcers?: readonly EgressEnforcer[];
  /** 生产装配显式注入的受控传输层，按已解析 IP 建连并保留原 SNI/Host。 */
  readonly egressTransport?: EgressTransport;
  /** 开启后 resolver 必须返回 IP 字面量，否则数据面失败关闭。 */
  readonly egressRequirePinnedAddress?: boolean;
  /** 生产开关：显式装配系统 DNS resolver、pinned transport 与严格解析模式。 */
  readonly egressProduction?: boolean;
  /** shell 命令的显式出站目标；未提供时结构化 shell 不声明网络目标（默认拒绝）。 */
  readonly egressTarget?: EgressTarget;
  /** read/grep/find 的字节、条目、深度与运行时间上限；超限显式截断或失败。 */
  readonly toolLimits?: ToolResourceLimits;
  /** shell 输出/CPU/时间上限；经 ShellRequest 透传给结构化后端。 */
  readonly shellLimits?: {
    readonly maxOutputBytes?: number;
    readonly maxCpuMs?: number;
    readonly maxRuntimeMs?: number;
  };
  /** 视作发射工具的工具名集合；缺省时由 emissionPolicy 决定（withhold 用默认清单，direct 为空）。 */
  readonly emissionTools?: readonly string[];
  /** 可选凭据保管库，需与 secretBroker 成对注入才启用占位符路径。 */
  readonly credentialVault?: CredentialVault;
  /** 可选凭据代理，需与 credentialVault 成对注入才启用占位符路径。 */
  readonly secretBroker?: SecretBroker;
  /** 统一 credential boundary（IF-11）：provider 创建时优先级高于 vault 对。 */
  readonly credentialBoundary?: CredentialBoundaryRef;
  /** 可选审计链：仅注入时为拒绝/发射/工具执行写 AuditRecord。 */
  readonly auditSink?: AuditSink;
  /** 权限策略 AST：与 gate 叠加，restrict 单调收紧，override 不可提升 bypass-immune 拒绝。 */
  readonly permissionPolicy?: PermissionPolicy;
  /** 四态审批通道；未注入 approvalBroker 时由 control-plane 工厂据此创建 broker。 */
  readonly approvalChannel?: ApprovalChannel;
  /** control-plane 创建的单一 broker；与 RPC approve 共用同一实例。 */
  readonly approvalBroker?: ApprovalBroker;
  /** ASK 时跳过非免疫 ASK 的 bypass 开关；DENY 不受影响。 */
  readonly permissionBypass?: boolean;
  /** 单次 run 的 provider 回合上限。 */
  readonly turnBudget?: number;
  /** 工具调用缺省超时（毫秒）；工具自身 timeoutMs 优先。 */
  readonly toolTimeoutMs?: number;
  /** 超时取消后等待工具确认终止的宽限期；未确认返回 unknown。 */
  readonly toolTimeoutConfirmationMs?: number;
  /**
   * 审计传输形态：默认 "memory" 保持零回归；"socket" 走进程外 daemon（仅含端点，不含密钥）。
   * 仅当未注入 auditSink 时生效。
   */
  readonly auditTransport?: "memory" | "socket";
  /** socket 模式的本地端点（unix:路径 或 tcp:host:port），绝不传签名密钥。 */
  readonly auditEndpoint?: string;
  /** socket 模式的客户端认证令牌；缺省从 AUDIT_CLIENT_TOKEN_ENV 读取，不进产物。 */
  readonly auditToken?: string;
  /** 可选会话存储：agent_end 的 newMessages 在 awaited listener 中逐条落盘后再 resolve prompt；创建时同步回放 committed transcript。 */
  readonly sessionStore?: SessionStore;
  /** 可选 broker；注入后所有模型请求统一经它路由，注册/切换不动 Agent 实例。 */
  readonly providerBroker?: ProviderBroker;
  /** broker 路由使用的 provider/model；可由 setProvider/setModel 热切换。 */
  readonly provider?: string;
  readonly model?: string;
  /**
   * 租户治理作用域（由 principal resolver 解析得到）：注入后 session/provider/effects/quota/audit
   * 全部按该 realm 解析；未注入时保持原有单租户行为。
   */
  readonly tenantScope?: TenantScope;
  /**
   * 可选压缩装配：surface/offloader 由 facade 创建并随 agent_end 落 SessionStore；
   * 不注入时压缩路径完全不启用，保持既有调用方零回归。
   */
  readonly compaction?: AgentCompactionOptions;
}

export interface AgentCompactionOptions {
  readonly budget: CompactionBudget;
  /** EoCC（阈值触发，默认）或 SAC（每动作一次）；两者共享 recap schema。 */
  readonly mode?: CompactionMode;
  /** 可注入自定义 surface（缺省新建内存 surface）。 */
  readonly surface?: SessionSurface;
  /** 可注入自定义 offloader 或 workspace store。 */
  readonly offloader?: Offloader;
  readonly workspaceStore?: WorkspaceStore;
  /** 文件持久 workspace 根目录；提供后 offloader 跨 agent 重启仍可 retrieve。 */
  readonly workspaceStorePath?: string;
  /** 传给默认 offloader 的输出字节上限；同时与 budget 阈值联动。 */
  readonly maxOutputBytes?: number;
  /** started/completed/failed/interrupted 事件；facade 同时把它们写入审计链。 */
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
  /** 运行中注入 steer 消息：下一轮轮首进入 transcript，无需等待新 prompt。 */
  steer(message: AgentMessage): void;
  /** 运行中注入 followUp 消息：按队列语义留到下一次轮首消费。 */
  followUp(message: AgentMessage): void;
  /** 注入 nextStep 消息：不唤醒当前 run，在 prepareNextTurn 时按 QueueMode claim。 */
  inject(message: AgentMessage): InboxMessage;
  /** 设置队列模式：all 全量消费、step 每次一条、interrupt 清空 nextStep 并插队 nextTurn。 */
  setQueueMode(mode: QueueMode): void;
  getQueueMode(): QueueMode;
  queueSize(target: QueueTarget): number;
  subscribe(listener: AgentListener): Disposer;
  abort(): void;
  /** 新建会话：清空会话上下文与在途状态，保留事件订阅。 */
  reset(): void;
  /** 取消在途工具并等待其 lease 结算；之后撤销插件贡献与审计连接。幂等。 */
  dispose(): Promise<void>;
  /** 只停止新准入（同步）；由装配层在关闭 watcher 前调用。 */
  closeAdmission(): void;
  readonly disposed: boolean;
  /** 与 waitForIdle 相同的 lease 视图：run + tool lease 计数。 */
  readonly activeLeaseCount: number;
  /** 本 agent 已产出的裁决包快照（按调用顺序）；审计 causalId 即 decisionId。 */
  decisionEnvelopes(): readonly DecisionEnvelope[];
  /** 安装或替换一个热重载插件世代；失败时旧世代保持 ACTIVE。 */
  hotSwapPlugin(id: string, plugin: AgentPlugin): HotPluginGeneration;
  /** 回滚到该世代被替换前的插件；用于 HMR 分区补偿。 */
  revertHotPlugin(generation: HotPluginGeneration): void;
  readonly hotPluginGenerations: readonly HotPluginGeneration[];
  waitForIdle(): Promise<void>;
  runTool(call: AgentToolCall): Promise<ToolFailure>;
  emitEffect(meta: EffectMeta): void;
  /** 显式启用 observabilitySpans 后返回真实 effect 树转出的 span 快照。 */
  spans(): readonly OtlpSpan[];
  resolveLogSink(options: SinkOptions): SinkResolution;
  /** T-26：观测服务显式装配入口（默认禁用，opt-in 后接 pipeline/spool/exporter）。 */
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
  /** 能力报告：本 agent 所有可见性判断共用的同一份探测事实。 */
  readonly capabilityReports: CapabilityReportMap;
  /** 能力诊断：从同一份报告折叠出的每个 builtin 工具/后端操作/关键层状态。 */
  readonly capabilityDiagnostics: readonly CapabilityDiagnostic[];
  /** 最终 active registry 中可供模型选择的工具名（可执行或显式注入）。 */
  readonly activeToolNames: readonly string[];
  readonly reasoningEffort: string | undefined;
  setReasoningEffort(effort: string | undefined): void;
  /** 发射回执快照：durableEffects 的真实回执 + egress 拒绝的失败回执。 */
  emissionReceipts(): readonly Receipt[];
  /** 内存/注入 sink 的同步封存；socket 模式抛错，须改用 finalizeAuditAsync。 */
  finalizeAudit(revision: number): AuditFinalization;
  /** socket 模式：由 daemon 封存标记并跨进程校验；非 socket 模式等价 finalizeAudit。 */
  finalizeAuditAsync(revision: number): Promise<AuditFinalization>;
  /** 关闭与审计 daemon 的连接；非 socket 模式为空操作。 */
  closeAudit(): Promise<void>;
  /** 用 AgentOptions 注入的凭据组件创建 provider 流；未注入时保持 dispatch 默认行为。 */
  createProviderStreamFn(config: AgentProviderConfig, fetchImpl?: typeof fetch): AgentStreamFn;
  /** 模型请求统一入口；生产装配中始终存在，register/switch 不重建 Agent。 */
  readonly providerBroker: ProviderBroker | undefined;
  registerProvider(id: string, streamFn: AgentStreamFn, options?: ProviderRegistrationOptions): Disposer;
  unregisterProvider(id: string): void;
  setProviderRoutes(routes: Readonly<Record<string, readonly string[]>>): void;
  setProviderFallback(providerIds: readonly string[]): void;
  setProvider(id: string | undefined): void;
  setModel(model: string | undefined): void;
  /** session/run 计费汇总，来自消息上的 done 终态而非 adapter 局部状态。 */
  readonly usageSummary: UsageSummary;
  lastRunUsage(): UsageSummary;
  /** 重新绑定 SessionStore 并从 committed transcript 回放；运行中拒绝。 */
  attachSessionStore(store: SessionStore): void;
  resumeSession(frameId: string): void;
  forkSession(fromId?: string): Promise<SessionStore>;
  truncateSession(frameId: string): Promise<SessionStore>;
  readonly sessionStore: SessionStore | undefined;
  readonly compaction: AgentCompactionHandle | undefined;
  /** 本 agent 绑定的租户作用域；单租户调用方为 undefined。 */
  readonly tenantScope: TenantScope | undefined;
  /** 通过审查并安装的插件：dispose 为 install() 原样返回的 disposer。 */
  readonly pluginInstallations: readonly PluginInstallation[];
  /** 全部候选插件的审查结论（含被禁用的）。 */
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

/** session/run 计费汇总；只统计带 usage 的 assistant 终态，错误与重试不重复计入。 */
export interface UsageSummary {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly durationMs: number;
  readonly responseId?: string;
  readonly requests: number;
  readonly errors: number;
}
