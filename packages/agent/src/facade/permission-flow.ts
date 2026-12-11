import {
  createEgressPolicy,
  createPinnedTransport,
  createSystemDnsResolver,
} from "@zeta-agent/security";
import type { ApprovalDecision, ApprovalRequest } from "../plugins/permissions/approval";
import type { AgentContext } from "./context";

export function setupPermission(ctx: AgentContext): void {
  ctx.egressPolicy = ctx.options.egressPolicy ?? createEgressPolicy();
  ctx.egressResolver = ctx.options.egressResolver;
  ctx.egressTransport = ctx.options.egressTransport;
  ctx.egressRequirePinnedAddress = ctx.options.egressRequirePinnedAddress === true;
  if (ctx.options.egressProduction === true) {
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
