import { defineServicePlugin } from "@zeta-agent/framework";
import { foldCapabilityReports, reportsFromBackend } from "./assembly/profile";
import { setupAudit } from "./facade/audit";
import { setupToolAssembly, DEFAULT_ASSEMBLY, listAssembly } from "./facade/assembly";
import { setupCompaction } from "./facade/compaction";
import { createAgentContext } from "./facade/context";
import { setupEmission } from "./facade/emission";
import { createAgentApi } from "./facade/agent-api";
import { createPluginApi } from "./facade/plugin-api";
import { setupPluginInfrastructure } from "./facade/plugin-contributions";
import { setupPermission } from "./facade/permission-flow";
import { setupProviders } from "./facade/providers";
import { setupSession } from "./facade/session";
import { setupTelemetry } from "./facade/telemetry";
import { setupToolDomain } from "./facade/tools";
import type { AgentOptions, Agent } from "./facade/types.agent";

export type {
  AgentEvent,
  AgentListener,
  AgentMessage,
  AgentState,
  AgentToolCallRecord,
  AgentToolCall,
  ToolFailure,
  AgentToolSchema,
  AgentStopReason,
  AgentUsage,
  AgentStreamError,
  AgentStreamChunk,
  AgentStreamRequest,
  AgentStreamFn,
  AgentProviderConfig,
  AgentRunErrorCode,
} from "./facade/types.stream";
export { AGENT_ERROR_CODES } from "./facade/types.stream";

// 插件管线归位到 agent-framework；类型重导出不进入运行时导出面，保持旧路径零回归。
export type {
  AgentPlugin,
  AgentPluginManager,
  HookChain,
  CompatExtensionApi,
  DurableExtensionSpec,
  PluginContribution,
  PluginTool,
  WrapRegistrationOptions,
  TaskRegistrationOptions,
  ContributionSnapshot,
  PluginInstallation,
  PluginReviewRecord,
  PluginApiSurface,
  HotPluginGeneration,
} from "./facade/types.plugin";
export { defineCompatExtension, defineDurableExtension } from "@zeta-agent/agent-framework";

export type {
  AuditFinalization,
  ConfirmRequest,
  ConfirmChannel,
  AgentOptions,
  AgentCompactionOptions,
  AgentCompactionHandle,
  Agent,
  UsageSummary,
} from "./facade/types.agent";

export { DEFAULT_ASSEMBLY, listAssembly };
export { createCapabilityProber } from "./assembly/capability-probes";

/**
 * 装配顺序与原实现一致：会话/安全 → 权限/审计/发射/压缩 → 工具与插件注册 →
 * 遥测/provider/工具域 → 对外门面。各阶段只通过 per-agent context 共享状态。
 */
export function createAgent(options: AgentOptions = {}): Agent {
  const ctx = createAgentContext(options);
  // 同步入口不自行探测：只消费注入的报告；缺省报告来自后端已经完成的真实探测。
  ctx.capabilityReports = options.capabilityReports ?? reportsFromBackend(
    ctx.securityBackend.capabilities(),
    ctx.structuredBackend.operations,
    { profile: ctx.assemblyProfile }
  );
  ctx.capabilityDiagnostics = foldCapabilityReports(ctx.assemblyProfile, ctx.capabilityReports);
  setupPermission(ctx);
  setupAudit(ctx);
  setupEmission(ctx);
  setupCompaction(ctx);
  setupToolAssembly(ctx);
  setupPluginInfrastructure(ctx);
  // T-26：观测服务插件默认禁用（noop 实现就绪）；显式 export 才接真实 sink。
  ctx.observabilityService = defineServicePlugin();
  setupTelemetry(ctx);
  setupProviders(ctx);
  setupSession(ctx);
  setupToolDomain(ctx);
  createPluginApi(ctx);
  return createAgentApi(ctx);
}
