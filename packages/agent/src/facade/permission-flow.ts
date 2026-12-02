import { createEgressPolicy } from "@zeta-agent/security";
import type { ApprovalDecision, ApprovalRequest } from "../plugins/permissions/approval";
import type { AgentContext } from "./context";

/** egress 默认拒绝；审批统一走 control-plane 提供的 broker，confirmChannel 已在装配层转成 channel。 */
export function setupPermission(ctx: AgentContext): void {
  ctx.egressPolicy = ctx.options.egressPolicy ?? createEgressPolicy();
  ctx.resolveApproval = async (request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> => {
    if (ctx.approvalBroker === undefined) {
      return { state: "unavailable", allowed: false, requestId: request.requestId, reason: "APPROVAL_BROKER_UNAVAILABLE" };
    }
    return ctx.approvalBroker.request(request, signal ?? ctx.activeSignal);
  };
}
