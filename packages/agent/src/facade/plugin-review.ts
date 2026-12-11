import { confinedPath, createLocalSafeBackend, createProfileBackend } from "@zeta-agent/security";
import type { BackendProfile, EgressPolicy, ExecutionBackend } from "@zeta-agent/security";
import type { ExtensionSource } from "@zeta-agent/framework";
import { DEFAULT_REDACT_RULES, type LoggerOptions } from "@zeta-agent/observability";
import { stableHash } from "./egress";
import { authorizeToolCall } from "./permission";
import type {
  AgentEvent,
  AgentPlugin,
  EventBus,
  GateDecision,
  InvocationGate,
  IsolatedPlugin,
} from "@zeta-agent/agent-framework";

export function createEventBus(): EventBus {
  const listeners = new Map<string, Set<(event: AgentEvent) => void>>();
  return {
    on(name, listener) {
      let bucket = listeners.get(name);
      if (bucket === undefined) {
        bucket = new Set();
        listeners.set(name, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket?.delete(listener);
      };
    },
    emit(name, event) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(event);
    },
  };
}

export function defaultSecurityBackend(
  allowedDirectories: readonly string[],
  profile: BackendProfile
): ExecutionBackend {
  if (profile === "local-safe") return createLocalSafeBackend({ allowedDirectories });
  return createProfileBackend(profile, { allowedDirectories });
}

export function defaultLoggerOptions(): LoggerOptions {
  return { runId: "agent", sink: () => {}, redactors: [...DEFAULT_REDACT_RULES] };
}

export function isIsolatedPlugin(value: AgentPlugin): value is AgentPlugin & IsolatedPlugin {
  return (value as { isolated?: unknown }).isolated === true;
}

export const GATE_DECISION: unique symbol = Symbol("zeta:gateDecision");

export function readGateDecision(event: AgentEvent): GateDecision | undefined {
  const decision = (event as Record<symbol, unknown>)[GATE_DECISION];
  return decision !== null && typeof decision === "object" ? (decision as GateDecision) : undefined;
}

export function extensionSourceOf(plugin: AgentPlugin): ExtensionSource {
  const hostDigest = plugin.source === undefined
    ? `host:${stableHash(JSON.stringify({
        name: plugin.name,
        version: plugin.version,
        contributions: plugin.contributions.map((item) =>
          `${item.kind}:${"name" in item ? String(item.name) : "text" in item ? String(item.text) : ""}`),
      }))}`
    : undefined;
  return {
    origin: (plugin.source as ExtensionSource["origin"]) ?? "user",
    digest: plugin.digest ?? hostDigest,
    ...(plugin.capabilities === undefined ? {} : { capabilities: plugin.capabilities }),
    trusted: plugin.trusted ?? (plugin.source === undefined),
  };
}

export function asHotPlugin(plugin: AgentPlugin): AgentPlugin {
  if ((plugin as { isolated?: unknown }).isolated !== true) return plugin;
  const candidate = plugin as AgentPlugin & Partial<IsolatedPlugin>;
  const missing: string[] = [];
  if (candidate.source === undefined) missing.push("source");
  if (typeof candidate.trusted !== "boolean") missing.push("trusted");
  if (typeof candidate.digest !== "string" || candidate.digest.length === 0) missing.push("digest");
  if (candidate.report === undefined) missing.push("report");
  if (typeof candidate.invoke !== "function") missing.push("invoke");
  if (missing.length > 0) throw new Error(`HOT_PLUGIN_ISOLATION_INCOMPLETE: ${missing.join(",")}`);
  return plugin;
}

export function createPluginInvocationGate(
  egressPolicy: EgressPolicy,
  allowedDirectories: readonly string[]
): InvocationGate {
  return {
    async check(request) {
      const event: unknown = request.event;
      if (event === null || typeof event !== "object") return;
      const args = event as Readonly<Record<string, unknown>>;
      const decision = await authorizeToolCall({
        subject: { stage: "plugin", tool: `${request.plugin}:${request.handlerId}`, input: args },
        decisionId: `invocation-${request.plugin}-${request.handlerId}`,
        egressPolicy,
      });
      if (decision.verdict === "DENY") {
        throw new Error(`${decision.egress.status === "denied" ? "EGRESS_DENIED" : "PERMISSION_DENIED"}:${decision.decisionId}`);
      }
      for (const key of ["path", "file", "filename", "cwd"] as const) {
        const value = args[key];
        if (typeof value !== "string" || value.length === 0) continue;
        try {
          confinedPath(value, allowedDirectories);
        } catch {
          throw new Error("FILE_CONFINEMENT_DENIED");
        }
      }
    },
  };
}
