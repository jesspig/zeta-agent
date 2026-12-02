import type { GateDecision } from "../plugins/permissions/guard";
import { evaluatePermissionPolicy, type PermissionPolicy, type PermissionSubject } from "../plugins/permissions/policy";

/**
 * 工具裁决唯一入口：把声明校验、策略 AST 与审批结果合并成一次决定。
 * 管线不再自判 ASK；facade 的 before 钩子只调用本函数一次。
 */
export function authorizeToolCall(subject: PermissionSubject, policy: PermissionPolicy | undefined, gate: ((input: PermissionSubject) => Promise<GateDecision>) | undefined): Promise<GateDecision> {
  if (gate !== undefined) return gate(subject);
  if (policy !== undefined) {
    const verdict = evaluatePermissionPolicy(policy, subject);
    return Promise.resolve({ behavior: verdict.behavior, reason: verdict.reason });
  }
  return Promise.resolve({ behavior: "ALLOW" });
}
