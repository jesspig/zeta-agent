import {
  createEgressPolicy,
  createPinnedTransport,
  createPolicyEnforcer,
  createSystemDnsResolver,
} from "@zeta-agent/security";
import { createApprovalBroker } from "../plugins/permissions/approval";
import type { AgentContext } from "./context";
import type { ApprovalState } from "../plugins/permissions/approval";

/** egress 默认拒绝与 ASK 四态审批：confirmChannel 仅作为布尔兼容适配器。 */
export function setupPermission(ctx: AgentContext): void {
  // 未注入策略时采用默认拒绝：没有显式 allow 规则，任何可推导的外联目标都被挡下。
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
  ctx.resolveApproval = async (
    stage: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    reason: string | undefined,
    toolSignal: AbortSignal | undefined
  ): Promise<{ readonly approved: boolean; readonly state: ApprovalState }> => {
    if (ctx.options.approvalChannel !== undefined) {
      const decision = await ctx.approvalBroker.request(
        {
          requestId: ctx.nextApprovalId(),
          stage,
          tool,
          args,
          ...(reason !== undefined ? { reason } : {}),
        },
        toolSignal ?? ctx.activeSignal
      );
      return { approved: decision.allowed, state: decision.state };
    }
    if (ctx.confirmChannel !== undefined) {
      try {
        const approved = await ctx.confirmChannel.confirm({
          stage,
          tool,
          args,
          ...(reason !== undefined ? { reason } : {}),
        });
        return { approved, state: approved ? "allowed-once" : "rejected" };
      } catch {
        return { approved: false, state: "unavailable" };
      }
    }
    return { approved: false, state: "unavailable" };
  };
}
