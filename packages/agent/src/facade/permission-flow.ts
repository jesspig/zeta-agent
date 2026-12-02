import {
  createEgressPolicy,
  createPinnedTransport,
  createPolicyEnforcer,
  createSystemDnsResolver,
} from "@zeta-agent/security";
import type { ApprovalDecision, ApprovalRequest } from "../plugins/permissions/approval";
import type { AgentContext } from "./context";

/** egress 默认拒绝；审批统一走 control-plane 提供的 broker，confirmChannel 已在装配层转成 channel。 */
export function setupPermission(ctx: AgentContext): void {
  ctx.egressPolicy = ctx.options.egressPolicy ?? createEgressPolicy();
  // 显式装配：resolver/transport 由宿主注入（生产不得使用恒等默认），
  // enforcer 始终注入同一策略裁决对象，保证参数级与数据面同源。
  ctx.egressResolver = ctx.options.egressResolver;
  ctx.egressEnforcers = ctx.options.egressEnforcers ?? [createPolicyEnforcer(ctx.egressPolicy)];
  ctx.egressTransport = ctx.options.egressTransport;
  ctx.egressRequirePinnedAddress = ctx.options.egressRequirePinnedAddress === true;
  if (ctx.options.egressProduction === true) {
    // 生产装配：不保留恒等 resolver，连接由解析出的 IP 直接建立。
    ctx.egressResolver = ctx.options.egressResolver ?? createSystemDnsResolver();
    ctx.egressTransport = ctx.options.egressTransport ?? createPinnedTransport();
    ctx.egressRequirePinnedAddress = true;
  }
  ctx.resolveApproval = async (request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> => {
    if (ctx.approvalBroker === undefined) {
      return { state: "unavailable", allowed: false, requestId: request.requestId, reason: "APPROVAL_BROKER_UNAVAILABLE" };
    }
    return ctx.approvalBroker.request(request, signal ?? ctx.activeSignal);
  };
}
