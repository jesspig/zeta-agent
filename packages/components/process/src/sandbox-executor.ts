/** T-11 类型来源（LaunchRequest：command/args/cwd/env 等启动请求面）。 */
import type { LaunchedProcess, LaunchRequest, ProcessLauncher } from "./types";

/**
 * T-11 统一 SandboxExecutor 契约（IF-01..IF-07）。
 *
 * 六方法流水线：validatePolicy → selectAdapter → prepare → launch → terminate → cleanup。
 * 失败关闭：任一环节失败抛结构化 SandboxError，绝不回落宿主直执行；
 * 兼容面：asProcessLauncher() 仅承载 confinement:"none" 的原路径。
 */

export type SandboxErrorCode =
  | "SANDBOX_UNAVAILABLE"
  | "SANDBOX_PREPARATION_FAILED"
  | "POLICY_DENIED"
  | "CAPABILITY_INSUFFICIENT"
  | "ADAPTER_PROBE_FAILED"
  | "EGRESS_DENIED"
  | "CREDENTIAL_UNAVAILABLE"
  | "CLEANUP_UNCONFIRMED";

export type Confinement = "none" | "partial" | "full";
export type Platform = NodeJS.Platform;
/** 六态能力：partial 不等于 active，skipped/emulated 不冒充 native pass。 */
export type CapabilityState = "active" | "partial" | "degraded" | "disabled" | "unsupported" | "pending";

export type EffectId =
  | "fs.read"
  | "fs.write"
  | "process.tree"
  | "network.egress"
  | "credential.inject"
  | "env.scrub"
  | "audit.emit";
export const EFFECT_IDS: readonly EffectId[] = [
  "fs.read",
  "fs.write",
  "process.tree",
  "network.egress",
  "credential.inject",
  "env.scrub",
  "audit.emit",
];

export interface SandboxEgressTarget {
  readonly scheme: "https" | "http" | "dns";
  readonly host: string;
  readonly port: number;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly pathPrefix?: string;
}

export interface SandboxEgressPolicy {
  readonly defaultAction: "deny" | "allow";
  readonly allowlist: readonly SandboxEgressTarget[];
  readonly denyAlways: readonly SandboxEgressTarget[];
  readonly dnsPolicy: "deny-first";
}

export interface CredentialRef {
  readonly id: string;
  readonly placeholder: string;
  readonly binding: SandboxEgressTarget;
  readonly ttlMs: number;
  readonly source: "vault";
}

export interface SandboxPolicy {
  readonly version: 1;
  readonly mode: Confinement;
  readonly requiredEffects: readonly EffectId[];
  readonly workspaceRoots: readonly string[];
  readonly additionalWritableRoots?: readonly string[];
  readonly denyOnly: readonly string[];
  readonly egress: SandboxEgressPolicy;
  readonly credentialMode: "reference-only" | "none";
  readonly envScrub: "minimal-allowlist" | "deny-secrets";
  readonly onCapabilityShortfall: "fail-closed";
  readonly approval?: { readonly required: boolean; readonly maxGrants: 1 };
}

export interface ApprovalGrant {
  readonly requestId: string;
  readonly consumed: boolean;
  readonly expiresAt: number;
}

export interface SandboxRequest extends LaunchRequest {
  readonly id: string;
  readonly policy: SandboxPolicy;
  readonly platform: Platform;
  readonly sessionId: string;
  readonly correlationId: string;
  readonly approvalGrant?: ApprovalGrant;
}

export interface LayerReport {
  readonly effect: EffectId;
  readonly state: CapabilityState;
  readonly mechanism: string;
  readonly evidence: string;
  readonly reason: string;
  readonly platformBound: boolean;
}

export interface CapabilityReport {
  readonly adapterId: string;
  readonly platform: Platform;
  readonly probedAt: number;
  readonly layers: Readonly<Record<EffectId, LayerReport>>;
  readonly overall: CapabilityState;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly code: SandboxErrorCode | "无";
  readonly effectivePolicy: SandboxPolicy;
  readonly requiredGrants: readonly ApprovalGrant[];
}

export interface PreparationTicket {
  readonly id: string;
  readonly adapterId: string;
  readonly state: "prepared";
  readonly report: CapabilityReport;
  readonly scrubbedEnv: Readonly<Record<string, string>>;
  readonly credentials: readonly CredentialRef[];
  readonly createdAt: number;
}

export interface TerminationReceipt {
  readonly ticketId: string;
  readonly pid: number | undefined;
  readonly exitCode: number | null;
  readonly treeTerminated: boolean;
  readonly at: number;
  readonly evidence: string;
}

export interface SandboxAdapter {
  readonly id: string;
  readonly platform: Platform;
  readonly priority: number;
  readonly nativeDependency?: string;
  probe(request: SandboxRequest): Promise<CapabilityReport>;
  prepare(request: SandboxRequest, report: CapabilityReport): Promise<PreparationTicket>;
  launch(ticket: PreparationTicket): LaunchedProcess;
  terminate(process: LaunchedProcess, ticket: PreparationTicket): Promise<TerminationReceipt>;
  cleanup(ticket: PreparationTicket, receipt: TerminationReceipt): Promise<void>;
}

export interface SandboxExecutor {
  readonly name: string;
  readonly confinement: Confinement;
  validatePolicy(policy: SandboxPolicy, request: SandboxRequest): PolicyDecision;
  selectAdapter(request: SandboxRequest): Promise<SandboxAdapter>;
  prepare(request: SandboxRequest): Promise<PreparationTicket>;
  launch(request: SandboxRequest): LaunchedProcess;
  terminate(ticket: PreparationTicket, process: LaunchedProcess): Promise<TerminationReceipt>;
  cleanup(ticket: PreparationTicket, receipt: TerminationReceipt): Promise<void>;
  asProcessLauncher(): ProcessLauncher;
}

/** 结构化失败：携带错误码与细节，禁止吞错或回落宿主直执行。 */
export class SandboxError extends Error {
  readonly code: SandboxErrorCode;
  readonly details: Readonly<Record<string, unknown>>;
  constructor(code: SandboxErrorCode, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(`[${code}] ${message}`);
    this.name = "SandboxError";
    this.code = code;
    this.details = details;
  }
}

export function isSandboxError(error: unknown): error is SandboxError {
  return error instanceof SandboxError;
}

const SENSITIVE_ENV_KEYS = [
  "apikey",
  "api_key",
  "token",
  "secret",
  "password",
  "passwd",
  "private_key",
  "privatekey",
  "credential",
  "authorization",
  "cookie",
  "session",
];

/** 环境净化：最小放行清单或拒绝密钥族；结果必须可安全记录。 */
export function scrubEnv(
  env: NodeJS.ProcessEnv | undefined,
  mode: SandboxPolicy["envScrub"],
  allowlist: readonly string[] = [
    "PATH",
    "HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "COMSPEC",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TERM",
    "TZ",
  ],
): Record<string, string> {
  const source = env ?? {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue;
    const upper = key.toUpperCase();
    const sensitive = SENSITIVE_ENV_KEYS.some((needle) => upper.includes(needle.toUpperCase()));
    if (mode === "minimal-allowlist") {
      if (!sensitive && allowlist.includes(upper)) out[key] = value;
    } else {
      // deny-secrets：全量透传但剔除密钥族
      if (!sensitive) out[key] = value;
    }
  }
  return out;
}

export interface SandboxExecutorOptions {
  readonly name?: string;
  readonly confinement: Confinement;
  readonly adapters: readonly SandboxAdapter[];
  /** confinement:"none" 兼容路径的底层 launcher。 */
  readonly processLauncher: ProcessLauncher;
  readonly now?: () => number;
  readonly generateId?: () => string;
}

/** 效果层是否满足要求：active/partial 视为满足；其余状态一律不足（fail-closed）。 */
export function effectsSatisfied(report: CapabilityReport, required: readonly EffectId[]): boolean {
  return required.every((effect) => {
    const layer = report.layers[effect];
    return layer !== undefined && (layer.state === "active" || layer.state === "partial");
  });
}

export function createSandboxExecutor(options: SandboxExecutorOptions): SandboxExecutor {
  const { confinement, adapters, processLauncher } = options;
  const name = options.name ?? "sandbox-executor";
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? (() => `sbx-${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  /** 票据登记簿：prepare(request) 后按 request.id 登记，launch(request) 同 id 取用（一次性）。 */
  const tickets = new Map<string, { readonly request: SandboxRequest; readonly ticket: PreparationTicket; readonly adapter: SandboxAdapter; readonly consumedGrant: boolean }>();

  function validatePolicy(policy: SandboxPolicy, request: SandboxRequest): PolicyDecision {
    const deny = (reason: string, code: SandboxErrorCode): PolicyDecision => ({
      allowed: false,
      reason,
      code,
      effectivePolicy: policy,
      requiredGrants: [],
    });
    if (policy.version !== 1) return deny("策略版本不受支持", "POLICY_DENIED");
    if (policy.onCapabilityShortfall !== "fail-closed") return deny("能力不足时必须 fail-closed", "POLICY_DENIED");
    if (policy.egress.dnsPolicy !== "deny-first") return deny("DNS 策略必须 deny-first", "POLICY_DENIED");
    if (policy.mode !== "none" && policy.workspaceRoots.length === 0) {
      return deny("非 none 隔离必须声明 workspaceRoots", "POLICY_DENIED");
    }
    for (const effect of policy.requiredEffects) {
      if (!EFFECT_IDS.includes(effect)) return deny(`未知效果: ${effect}`, "POLICY_DENIED");
    }
    // 授权缺失/过期不在此处否决：属 prepare 阶段的 CREDENTIAL_UNAVAILABLE 语义（IF-03）
    if (request.policy !== policy) {
      // request.policy 与传入 policy 必须同源，防止策略与请求错配
      return deny("请求携带的策略与待验证策略不一致", "POLICY_DENIED");
    }
    return {
      allowed: true,
      reason: "策略校验通过",
      code: "无",
      effectivePolicy: policy,
      requiredGrants: policy.approval?.required === true && request.approvalGrant !== undefined ? [request.approvalGrant] : [],
    };
  }

  async function selectAdapter(request: SandboxRequest): Promise<SandboxAdapter> {
    if (request.policy.mode === "none") {
      throw new SandboxError("SANDBOX_UNAVAILABLE", "confinement none 不经适配器选择；请走 asProcessLauncher() 兼容路径", { requestId: request.id });
    }
    const candidates = adapters
      .filter((adapter) => adapter.platform === request.platform)
      .sort((a, b) => a.priority - b.priority);
    if (candidates.length === 0) {
      throw new SandboxError("SANDBOX_UNAVAILABLE", `平台 ${request.platform} 未注册任何适配器`, { requestId: request.id, platform: request.platform });
    }
    let lastProbeFailure: SandboxError | undefined;
    for (const adapter of candidates) {
      let report: CapabilityReport;
      try {
        report = await adapter.probe(request);
      } catch (error) {
        lastProbeFailure = new SandboxError("ADAPTER_PROBE_FAILED", `适配器 ${adapter.id} 探测失败: ${error instanceof Error ? error.message : String(error)}`, { adapterId: adapter.id });
        continue;
      }
      if (report.overall === "unsupported" || report.overall === "disabled") continue;
      if (!effectsSatisfied(report, request.policy.requiredEffects)) {
        lastProbeFailure = new SandboxError("CAPABILITY_INSUFFICIENT", `适配器 ${adapter.id} 无法满足所需效果`, {
          adapterId: adapter.id,
          missing: request.policy.requiredEffects.filter((effect) => {
            const layer = report.layers[effect];
            return layer === undefined || (layer.state !== "active" && layer.state !== "partial");
          }),
        });
        continue;
      }
      return adapter;
    }
    throw lastProbeFailure ?? new SandboxError("SANDBOX_UNAVAILABLE", "无可用适配器", { requestId: request.id });
  }

  async function prepare(request: SandboxRequest): Promise<PreparationTicket> {
    const decision = validatePolicy(request.policy, request);
    if (!decision.allowed) throw new SandboxError(decision.code === "无" ? "POLICY_DENIED" : decision.code, decision.reason, { requestId: request.id });
    if (request.policy.mode === "none") {
      throw new SandboxError("SANDBOX_UNAVAILABLE", "confinement none 不需要沙箱准备", { requestId: request.id });
    }
    const adapter = await selectAdapter(request);
    let report: CapabilityReport;
    try {
      report = await adapter.probe(request);
    } catch (error) {
      throw error instanceof SandboxError ? error : new SandboxError("ADAPTER_PROBE_FAILED", `准备阶段探测失败: ${error instanceof Error ? error.message : String(error)}`, { adapterId: adapter.id });
    }
    if (!effectsSatisfied(report, request.policy.requiredEffects)) {
      throw new SandboxError("CAPABILITY_INSUFFICIENT", "准备阶段复查效果不足（fail-closed）", { adapterId: adapter.id, requestId: request.id });
    }
    if (request.policy.credentialMode === "reference-only" && request.policy.requiredEffects.includes("credential.inject")) {
      const expired = (request.approvalGrant?.expiresAt ?? 0) <= now();
      if (request.approvalGrant === undefined || request.approvalGrant.consumed || expired) {
        throw new SandboxError("CREDENTIAL_UNAVAILABLE", "凭据引用缺少有效一次性授权", { requestId: request.id });
      }
    }
    try {
      const ticket = await adapter.prepare(request, report);
      tickets.set(request.id, {
        request,
        ticket,
        adapter,
        consumedGrant: request.policy.approval?.required === true && request.approvalGrant !== undefined,
      });
      return ticket;
    } catch (error) {
      throw error instanceof SandboxError ? error : new SandboxError("SANDBOX_PREPARATION_FAILED", `适配器 ${adapter.id} 准备失败: ${error instanceof Error ? error.message : String(error)}`, { adapterId: adapter.id, requestId: request.id });
    }
  }

  function launch(request: SandboxRequest): LaunchedProcess {
    const decision = validatePolicy(request.policy, request);
    if (!decision.allowed) throw new SandboxError(decision.code === "无" ? "POLICY_DENIED" : decision.code, decision.reason, { requestId: request.id });
    const entry = tickets.get(request.id);
    if (entry === undefined) {
      throw new SandboxError(
        "SANDBOX_PREPARATION_FAILED",
        "launch 必须先经 executor.prepare(request) 取得 PreparationTicket；未准备的启动一律拒绝（fail-closed）",
        { requestId: request.id },
      );
    }
    if (entry.request !== request) {
      throw new SandboxError("POLICY_DENIED", "请求对象与准备时不一致，拒绝启动", { requestId: request.id });
    }
    // 一次性授权：approval.required 时票据只能 launch 一次
    if (entry.consumedGrant) {
      tickets.delete(request.id);
    }
    return entry.adapter.launch(entry.ticket);
  }

  async function terminate(ticket: PreparationTicket, process: LaunchedProcess): Promise<TerminationReceipt> {
    const adapter = adapters.find((candidate) => candidate.id === ticket.adapterId);
    if (adapter === undefined) {
      throw new SandboxError("SANDBOX_UNAVAILABLE", `票据适配器 ${ticket.adapterId} 未注册，拒绝终止`, { ticketId: ticket.id });
    }
    try {
      return await adapter.terminate(process, ticket);
    } catch (error) {
      throw error instanceof SandboxError ? error : new SandboxError("SANDBOX_UNAVAILABLE", `终止失败: ${error instanceof Error ? error.message : String(error)}`, { ticketId: ticket.id });
    }
  }

  async function cleanup(ticket: PreparationTicket, receipt: TerminationReceipt): Promise<void> {
    if (!receipt.treeTerminated) {
      throw new SandboxError("CLEANUP_UNCONFIRMED", "进程树未确认终止，禁止清理（fail-closed）", { ticketId: ticket.id, receipt });
    }
    const adapter = adapters.find((candidate) => candidate.id === ticket.adapterId);
    if (adapter === undefined) {
      throw new SandboxError("SANDBOX_UNAVAILABLE", `票据适配器 ${ticket.adapterId} 未注册，拒绝清理`, { ticketId: ticket.id });
    }
    try {
      await adapter.cleanup(ticket, receipt);
    } catch (error) {
      throw error instanceof SandboxError ? error : new SandboxError("CLEANUP_UNCONFIRMED", `清理未确认: ${error instanceof Error ? error.message : String(error)}`, { ticketId: ticket.id });
    }
  }

  function asProcessLauncher(): ProcessLauncher {
    // 兼容面：仅承载 confinement none 的原路径。沙箱化执行必须走 prepare/adapter.launch 流水线。
    if (confinement !== "none") {
      return {
        name: `${name}-guarded`,
        confinement,
        launch: () => {
          throw new SandboxError("SANDBOX_UNAVAILABLE", `confinement=${confinement} 不允许经 asProcessLauncher 直执行；请走 executor.prepare 流水线`, {});
        },
      };
    }
    return { name: `${name}-compat`, confinement: "none", launch: (request) => processLauncher.launch(request) };
  }

  return Object.freeze({
    name,
    confinement,
    validatePolicy,
    selectAdapter,
    prepare,
    launch,
    terminate,
    cleanup,
    asProcessLauncher,
  });
}
