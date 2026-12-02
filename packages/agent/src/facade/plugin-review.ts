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

/** 插件间共享的轻量事件总线；按注册顺序同步派发。 */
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
  // local-safe 是真实的结构化文件边界；进程隔离层保持 unsupported 并失败关闭。
  // 其他 profile 未接真实执行器时明确声明 unsupported/degraded，绝不伪装 active。
  if (profile === "local-safe") return createLocalSafeBackend({ allowedDirectories });
  return createProfileBackend(profile, { allowedDirectories });
}

export function defaultLoggerOptions(): LoggerOptions {
  // T-28：默认脱敏不可关闭——默认规则集恒在，用户后续 addRedactor 只能追加。
  return { runId: "agent", sink: () => {}, redactors: [...DEFAULT_REDACT_RULES] };
}

/** 运行时识别隔离插件：品牌字段与隔离求值器一一对应，不能靠字符串猜测。 */
export function isIsolatedPlugin(value: AgentPlugin): value is AgentPlugin & IsolatedPlugin {
  return (value as { isolated?: unknown }).isolated === true;
}

/** beforeToolCall 链的 GateDecision 传递槽：事件对象为同一引用，链上各 listener 写入、管线统一裁决。 */
export const GATE_DECISION: unique symbol = Symbol("zeta:gateDecision");

export function readGateDecision(event: AgentEvent): GateDecision | undefined {
  const decision = (event as Record<symbol, unknown>)[GATE_DECISION];
  return decision !== null && typeof decision === "object" ? (decision as GateDecision) : undefined;
}

/**
 * 宿主审查入口的唯一 source 构造（T-14）：初始安装与热替换共用同一函数，
 * 保证「同一审查入口」是结构事实而非注释口号。宿主显式传入且未标记来源的
 * 插件视为可信；标记外部来源但未 trusted 的由策略裁决。
 */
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

/**
 * 热替换入口的隔离插件字段校验（T-14）：isolated 插件必须带齐
 * source/trusted/digest/isolated/report/invoke，缺任一拒绝热替换
 * （AC-14 的 isIsolatedPlugin 生效面）；非隔离插件原样通过。
 */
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

/**
 * 隔离插件 IPC 调用的宿主门禁：直接复用 T-11 出站策略/T-12 文件边界，
 * 不另起炉灶。任何携带网络目标或文件路径的参数都先过这两条既有边界。
 */
export function createPluginInvocationGate(
  egressPolicy: EgressPolicy,
  allowedDirectories: readonly string[]
): InvocationGate {
  return {
    async check(request) {
      const event: unknown = request.event;
      if (event === null || typeof event !== "object") return;
      const args = event as Readonly<Record<string, unknown>>;
      // 插件 invocation 也只消费统一裁决包的 verdict/decisionId，不自判 egress。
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
