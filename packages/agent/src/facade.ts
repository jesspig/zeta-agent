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
export type { CompactionEvent } from "@zeta-agent/agent-framework";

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

export function createAgent(options: AgentOptions = {}): Agent {
  const ctx = createAgentContext(options);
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
  ctx.observabilityService = defineServicePlugin();
  setupTelemetry(ctx);
  setupProviders(ctx);
  setupSession(ctx);
  setupToolDomain(ctx);
  createPluginApi(ctx);
  return createAgentApi(ctx);
}
