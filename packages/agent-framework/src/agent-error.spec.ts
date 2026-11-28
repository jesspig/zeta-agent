import { describe, expect, test } from "bun:test";
import {
  AI_ERROR_REASONS,
  DEFAULT_PARTIAL_FAILURE,
  MAX_RETRY_DELAY_MS,
  createAgentError,
  defineErrorCode,
  isAgentError,
  isAiErrorRetryable,
  planBudgetedRetry,
  projectAiErrorReason,
  resolvePartialFailure,
  sanitizeDebugUrl,
  type AiErrorReason,
  type ProviderErrorKind,
} from "./agent-error";

/**
 * T-17 / AC-17：11 类 reason 可枚举；部分失败按矩阵处理；无明文泄漏。
 */

describe("T-17 统一错误模型", () => {
  test("defineErrorCode 码表：字段齐全，非法输入拒绝", () => {
    const code = defineErrorCode("EGRESS_DENIED", {
      msg: "出站目标未被 allow 规则覆盖",
      level: "error",
      retryable: false,
      affectStability: false,
    });
    expect(code.code).toBe("EGRESS_DENIED");
    expect(code.level).toBe("error");
    expect(code.retryable).toBe(false);
    expect(code.affectStability).toBe(false);
    expect(() => defineErrorCode("", { msg: "x", level: "warn", retryable: true, affectStability: false })).toThrow("ERROR_CODE_INVALID");
    expect(() => defineErrorCode("X", { msg: "", level: "warn", retryable: true, affectStability: false })).toThrow("ERROR_MSG_INVALID");
  });

  test("createAgentError：trace/fiber 归因 + 脱敏 debugURL", () => {
    const code = defineErrorCode("PROVIDER_STREAM_BROKEN", { msg: "流中断", level: "error", retryable: true, affectStability: true });
    const error = createAgentError({
      errorCode: code,
      cause: new Error("socket hang up"),
      traceId: "trace-123",
      fiberId: "fiber-9",
      debugURL: "https://console.provider.test/trace/abc?key=SECRET&token=tok&region=cn-north",
    });
    expect(error.code).toBe("PROVIDER_STREAM_BROKEN");
    expect(error.traceId).toBe("trace-123");
    expect(error.fiberId).toBe("fiber-9");
    expect(error.retryable).toBe(true);
    expect(error.affectStability).toBe(true);
    // 无明文泄漏：凭据族查询参数被移除，非凭据参数保留。
    expect(error.debugURL).toBeDefined();
    expect(error.debugURL!).not.toContain("SECRET");
    expect(error.debugURL!).not.toContain("tok=");
    expect(error.debugURL!).toContain("region=cn-north");
    expect(isAgentError(error)).toBe(true);
    expect(isAgentError(new Error("plain"))).toBe(false);
  });

  test("debugURL 脱敏：userinfo 剥离、非法 URL 占位、大小写变体绕过被拒", () => {
    expect(sanitizeDebugUrl("https://user:pass@host.test/path?api_key=x&id=7")).toBe("https://host.test/path?id=7");
    expect(sanitizeDebugUrl("https://h.test/?TOKEN=leak")).not.toContain("leak");
    expect(sanitizeDebugUrl("https://h.test/?Api_Key=leak")).not.toContain("leak");
    expect(sanitizeDebugUrl("not a url at all?secret=1")).toBe("<invalid-debug-url>");
    expect(sanitizeDebugUrl(undefined)).toBeUndefined();
  });

  test("AIError 11 类 reason 可枚举且不重复（AC-17 第一分句）", () => {
    expect(AI_ERROR_REASONS).toHaveLength(11);
    expect(new Set(AI_ERROR_REASONS).size).toBe(11);
    const expected: AiErrorReason[] = [
      "invalid_request", "auth", "rate_limit", "quota", "content_policy",
      "provider_internal", "transport", "invalid_provider_output",
      "unknown_provider", "timeout", "unsupported_operation",
    ];
    expect([...AI_ERROR_REASONS].sort()).toEqual([...expected].sort());
  });

  test("isRetryable 判定表：不可重试类不进入重试预算", () => {
    for (const reason of ["auth", "invalid_request", "content_policy", "unknown_provider", "unsupported_operation"] as const) {
      expect(isAiErrorRetryable(reason)).toBe(false);
    }
    for (const reason of ["rate_limit", "quota", "provider_internal", "transport", "invalid_provider_output", "timeout"] as const) {
      expect(isAiErrorRetryable(reason)).toBe(true);
    }
  });

  test("11 类 → 8 类投影全覆盖（provider 适配器分类兼容，保留既有 kind）", () => {
    const validKinds = new Set<ProviderErrorKind>([
      "rate_limit", "server", "timeout", "network", "auth", "invalid_request", "aborted", "unknown",
    ]);
    for (const reason of AI_ERROR_REASONS) {
      const kind = projectAiErrorReason(reason);
      expect(validKinds.has(kind)).toBe(true);
    }
    expect(projectAiErrorReason("quota")).toBe("rate_limit");
    expect(projectAiErrorReason("content_policy")).toBe("invalid_request");
    expect(projectAiErrorReason("provider_internal")).toBe("server");
    expect(projectAiErrorReason("transport")).toBe("network");
  });

  test("部分失败矩阵：未登记工具走保守默认；maxRetry 钳位；onError 语义可查", () => {
    expect(resolvePartialFailure(undefined, "any-tool")).toEqual(DEFAULT_PARTIAL_FAILURE);
    const matrix = {
      "web.fetch": { onError: "retry" as const, retryable: true, maxRetry: 2, compensation: "none" as const },
      "shell.run": { onError: "abort" as const, retryable: false, maxRetry: 9, compensation: "required" as const },
    };
    expect(resolvePartialFailure(matrix, "web.fetch").onError).toBe("retry");
    // maxRetry 上限 3：防重试风暴。
    expect(resolvePartialFailure(matrix, "shell.run").maxRetry).toBe(3);
    expect(resolvePartialFailure(matrix, "unregistered")).toEqual(DEFAULT_PARTIAL_FAILURE);
  });

  test("分层预算：15min cap、不可达独立预算、timeout 限次、retryOneShot", () => {
    // 不可重试类直接拒绝。
    expect(planBudgetedRetry({ reason: "auth", kindCounts: {}, budgets: {} }).allowed).toBe(false);
    // 不可达独立预算（默认 1）：第一次允许、第二次耗尽。
    const first = planBudgetedRetry({ reason: "transport", kindCounts: { network: 0 }, budgets: {} });
    expect(first.allowed).toBe(true);
    const second = planBudgetedRetry({ reason: "transport", kindCounts: { network: 1 }, budgets: {} });
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe("budget_exhausted");
    // 独立预算放宽到 2。
    expect(planBudgetedRetry({ reason: "transport", kindCounts: { network: 1 }, budgets: { unreachable: 2 } }).allowed).toBe(true);
    // timeout 限次。
    expect(planBudgetedRetry({ reason: "timeout", kindCounts: { timeout: 1 }, budgets: { timeout: 1 } }).allowed).toBe(false);
    expect(planBudgetedRetry({ reason: "timeout", kindCounts: { timeout: 0 }, budgets: { timeout: 1 } }).allowed).toBe(true);
    // retry-after 钳位 15min（防恶意 retry-after 24h）。
    const malicious = planBudgetedRetry({
      reason: "rate_limit",
      kindCounts: {},
      budgets: {},
      retryAfterMs: 24 * 60 * 60 * 1000,
    });
    expect(malicious.allowed).toBe(true);
    expect(malicious.delayMs).toBe(MAX_RETRY_DELAY_MS);
    expect(malicious.reason).toBe("delay_capped");
    // retryOneShot：一次补试后拒绝。
    const oneShot = { reason: "provider_internal" as const, budgets: { oneShot: true } as const };
    expect(planBudgetedRetry({ ...oneShot, kindCounts: {}, alreadyRetriedOnce: false }).allowed).toBe(true);
    expect(planBudgetedRetry({ ...oneShot, kindCounts: {}, alreadyRetriedOnce: true }).allowed).toBe(false);
    expect(planBudgetedRetry({ ...oneShot, kindCounts: {}, alreadyRetriedOnce: true }).reason).toBe("one_shot_spent");
  });
});
