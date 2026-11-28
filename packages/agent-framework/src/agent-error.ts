/**
 * 统一错误模型（T-17 / IF-09）。
 *
 * 机制取自 coze errorx（ErrorLevel 三级 + PartialFailureMatrix）与
 * opencode AIError（11 类 reason + isRetryable 判定表 + 分层重试预算）：
 * - defineErrorCode 是唯一码表入口：code → { msg, level, retryable, affectStability }；
 * - AgentError 携带 trace/fiber 归因与脱敏 debugURL（无明文凭据）；
 * - 11 类 AIError reason 可枚举，并投影到 provider 层既有的 8 类
 *   ProviderErrorKind（rate_limit/server/timeout/network/auth/invalid_request/
 *   aborted/unknown）——分类兼容，不另起炉灶；
 * - 工具部分失败按矩阵处置（onError/retryable/maxRetry/compensation），
 *   warn 级失败不终止 turn，让模型经 tool-result error 自我纠正。
 */

/** 错误级别：warn 级失败不终止 turn；cancel 表示用户侧取消。 */
export type AgentErrorLevel = "warn" | "error" | "cancel";

export interface ErrorCodeOptions {
  readonly msg: string;
  readonly level: AgentErrorLevel;
  readonly retryable: boolean;
  readonly affectStability: boolean;
}

/** 码表条目：defineErrorCode 的产物；码表之外不允许临时造错误码。 */
export interface ErrorCode<Code extends string = string> {
  readonly code: Code;
  readonly msg: string;
  readonly level: AgentErrorLevel;
  readonly retryable: boolean;
  readonly affectStability: boolean;
}

/** defineErrorCode 是唯一码表入口（结构化、可枚举、可审计）。 */
export function defineErrorCode<Code extends string>(code: Code, options: ErrorCodeOptions): ErrorCode<Code> {
  if (typeof code !== "string" || code.length === 0) throw new Error("ERROR_CODE_INVALID");
  if (typeof options.msg !== "string" || options.msg.length === 0) throw new Error("ERROR_MSG_INVALID");
  return {
    code,
    msg: options.msg,
    level: options.level,
    retryable: options.retryable === true,
    affectStability: options.affectStability === true,
  };
}

export interface AgentErrorInit {
  readonly errorCode: ErrorCode;
  readonly cause?: unknown;
  /** 因果归因：trace 关联（DebugURL 由 sanitizeDebugUrl 脱敏后生成）。 */
  readonly traceId?: string;
  readonly fiberId?: string;
  /** 原始（未脱敏）debug URL；经脱敏后挂到 error.debugURL。 */
  readonly debugURL?: string;
  readonly extra?: Record<string, unknown>;
}

export interface AgentError extends Error {
  readonly code: string;
  readonly msg: string;
  readonly level: AgentErrorLevel;
  readonly retryable: boolean;
  readonly affectStability: boolean;
  readonly traceId?: string;
  readonly fiberId?: string;
  /** 已脱敏的调试链接：查询串中的凭据参数已移除。 */
  readonly debugURL?: string;
  readonly extra: Readonly<Record<string, unknown>> | undefined;
}

/** debugURL 查询串脱敏：凭据族参数一律移除，不接受大小写变体绕过。 */
const DEBUG_URL_SENSITIVE_PATTERN = /(key|token|secret|credential|signature|sig|password|authorization|apikey|api_key|access_token|refresh_token)/i;

export function sanitizeDebugUrl(url: string | undefined): string | undefined {
  if (url === undefined || url.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // 非法 URL 不透传原始串（可能携带明文），返回占位。
    return "<invalid-debug-url>";
  }
  for (const name of [...parsed.searchParams.keys()]) {
    if (DEBUG_URL_SENSITIVE_PATTERN.test(name)) parsed.searchParams.delete(name);
  }
  // userinfo（user:pass@host）一律剥离。
  if (parsed.username !== "" || parsed.password !== "") {
    parsed.username = "";
    parsed.password = "";
  }
  return parsed.toString();
}

export function createAgentError(init: AgentErrorInit): AgentError {
  const { errorCode } = init;
  const error = new Error(errorCode.msg);
  error.name = "AgentError";
  // AgentError 契约字段 readonly：经中间可变面装配后按契约类型返回（单点装配，无重复写入）。
  const agentError = error as Error & {
    code: string;
    msg: string;
    level: AgentErrorLevel;
    retryable: boolean;
    affectStability: boolean;
    traceId?: string;
    fiberId?: string;
    debugURL?: string;
    extra?: Record<string, unknown>;
  };
  agentError.code = errorCode.code;
  agentError.msg = errorCode.msg;
  agentError.level = errorCode.level;
  agentError.retryable = errorCode.retryable;
  agentError.affectStability = errorCode.affectStability;
  if (init.cause !== undefined) (agentError as { cause?: unknown }).cause = init.cause;
  if (init.traceId !== undefined) agentError.traceId = init.traceId;
  if (init.fiberId !== undefined) agentError.fiberId = init.fiberId;
  const debugURL = sanitizeDebugUrl(init.debugURL);
  if (debugURL !== undefined) agentError.debugURL = debugURL;
  agentError.extra = init.extra;
  return agentError as unknown as AgentError;
}

/** AgentError 判定：结构化字段齐全才按统一错误处理，普通 Error 不冒充。 */
export function isAgentError(value: unknown): value is AgentError {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.code !== undefined &&
    record.msg !== undefined &&
    record.level !== undefined &&
    record.retryable !== undefined &&
    record.affectStability !== undefined
  );
}

// ---------------------------------------------------------------------------
// AIError 11 类 reason（opencode）与 isRetryable 判定表
// ---------------------------------------------------------------------------

export type AiErrorReason =
  | "invalid_request"
  | "auth"
  | "rate_limit"
  | "quota"
  | "content_policy"
  | "provider_internal"
  | "transport"
  | "invalid_provider_output"
  | "unknown_provider"
  | "timeout"
  | "unsupported_operation";

/** 11 类 reason 可枚举（AC-17：码表之外不允许临时 reason）。 */
export const AI_ERROR_REASONS: readonly AiErrorReason[] = Object.freeze([
  "invalid_request",
  "auth",
  "rate_limit",
  "quota",
  "content_policy",
  "provider_internal",
  "transport",
  "invalid_provider_output",
  "unknown_provider",
  "timeout",
  "unsupported_operation",
]);

/** isRetryable 判定表：不可重试类（auth/content_policy/invalid_request/unknown_provider/unsupported_operation）不进入重试预算。 */
const AI_ERROR_RETRYABLE: Readonly<Record<AiErrorReason, boolean>> = Object.freeze({
  invalid_request: false,
  auth: false,
  rate_limit: true,
  quota: true,
  content_policy: false,
  provider_internal: true,
  transport: true,
  invalid_provider_output: true,
  unknown_provider: false,
  timeout: true,
  unsupported_operation: false,
});

export function isAiErrorRetryable(reason: AiErrorReason): boolean {
  return AI_ERROR_RETRYABLE[reason] === true;
}

/** provider 层既有 8 类分类（rate_limit/server/timeout/network/auth/invalid_request/aborted/unknown）。 */
export type ProviderErrorKind =
  | "rate_limit"
  | "server"
  | "timeout"
  | "network"
  | "auth"
  | "invalid_request"
  | "aborted"
  | "unknown";

/** 11 类 → 8 类投影：分类兼容，provider 适配器无须二次改造（T-17 步骤 2）。 */
const AI_ERROR_TO_PROVIDER_KIND: Readonly<Record<AiErrorReason, ProviderErrorKind>> = Object.freeze({
  invalid_request: "invalid_request",
  auth: "auth",
  rate_limit: "rate_limit",
  quota: "rate_limit",
  content_policy: "invalid_request",
  provider_internal: "server",
  transport: "network",
  invalid_provider_output: "server",
  unknown_provider: "unknown",
  timeout: "timeout",
  unsupported_operation: "invalid_request",
});

export function projectAiErrorReason(reason: AiErrorReason): ProviderErrorKind {
  return AI_ERROR_TO_PROVIDER_KIND[reason];
}

// ---------------------------------------------------------------------------
// 工具部分失败矩阵（coze PartialFailureMatrix）
// ---------------------------------------------------------------------------

export interface PartialFailurePolicy {
  /** 失败处置：continue（warn 级继续 turn）/ retry（按 maxRetry 重试）/ abort（终止）。 */
  readonly onError: "continue" | "retry" | "abort";
  readonly retryable: boolean;
  readonly maxRetry: number;
  readonly compensation: "required" | "optional" | "none";
}

export type PartialFailureMatrix = Readonly<Record<string, PartialFailurePolicy>>;

/** 保守默认：继续 turn（tool-result error 让模型自我纠正）、不自动重试、无补偿声明。 */
export const DEFAULT_PARTIAL_FAILURE: PartialFailurePolicy = Object.freeze({
  onError: "continue",
  retryable: false,
  maxRetry: 0,
  compensation: "none",
});

/** 矩阵解析：未登记的工具走保守默认；登记项不得低于默认保守度（maxRetry 上限 3）。 */
export function resolvePartialFailure(matrix: PartialFailureMatrix | undefined, tool: string): PartialFailurePolicy {
  const entry = matrix?.[tool];
  if (entry === undefined) return DEFAULT_PARTIAL_FAILURE;
  return Object.freeze({
    onError: entry.onError,
    retryable: entry.retryable === true,
    maxRetry: Math.min(3, Math.max(0, Math.floor(entry.maxRetry))),
    compensation: entry.compensation,
  });
}

// ---------------------------------------------------------------------------
// 分层重试预算（opencode）：15min cap + 不可达独立预算 + timeout 限次 + retryOneShot
// ---------------------------------------------------------------------------

/** retry-after 上限：15 分钟（防恶意/时钟漂移造成无界等待）。 */
export const MAX_RETRY_DELAY_MS = 15 * 60 * 1000;

export interface RetryBudgets {
  /** 不可达（network/transport）独立预算：与通用 maxRetries 分开计数。 */
  readonly unreachable?: number;
  /** timeout 独立限次。 */
  readonly timeout?: number;
  /** retryOneShot：无论 maxRetries，最多再试一次。 */
  readonly oneShot?: boolean;
}

export interface BudgetedRetryPlan {
  readonly allowed: boolean;
  readonly delayMs: number;
  readonly reason?: "budget_exhausted" | "not_retryable" | "one_shot_spent" | "delay_capped";
  readonly cappedDelayMs?: number;
}

/**
 * 分层预算裁决：按错误类别独立计数；retry-after 钳位 15min；
 * retryOneShot 只允许一次补试。plan 是纯函数（调用方持有计数）。
 */
export function planBudgetedRetry(plan: {
  readonly reason: AiErrorReason;
  readonly kindCounts: Readonly<Record<string, number>>;
  readonly budgets: RetryBudgets;
  readonly retryAfterMs?: number;
  readonly alreadyRetriedOnce?: boolean;
}): BudgetedRetryPlan {
  if (!isAiErrorRetryable(plan.reason)) {
    return { allowed: false, delayMs: 0, reason: "not_retryable" };
  }
  const kind = projectAiErrorReason(plan.reason);
  const budgets = plan.budgets;
  if (budgets.oneShot === true) {
    return plan.alreadyRetriedOnce === true
      ? { allowed: false, delayMs: 0, reason: "one_shot_spent" }
      : { allowed: true, delayMs: cappedDelay(plan.retryAfterMs) };
  }
  const limit =
    kind === "network" || plan.reason === "transport"
      ? budgets.unreachable ?? 1
      : plan.reason === "timeout"
        ? budgets.timeout ?? 1
        : Number.POSITIVE_INFINITY;
  const used = plan.kindCounts[kind] ?? 0;
  if (used >= limit) return { allowed: false, delayMs: 0, reason: "budget_exhausted" };
  const rawDelay = plan.retryAfterMs ?? 0;
  if (rawDelay > MAX_RETRY_DELAY_MS) {
    return { allowed: true, delayMs: MAX_RETRY_DELAY_MS, cappedDelayMs: MAX_RETRY_DELAY_MS, reason: "delay_capped" };
  }
  return { allowed: true, delayMs: cappedDelay(plan.retryAfterMs) };
}

function cappedDelay(retryAfterMs: number | undefined): number {
  return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, retryAfterMs ?? 0));
}
