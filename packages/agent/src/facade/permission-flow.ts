import { createEgressPolicy } from "@zeta-agent/security";
import { createApprovalBroker } from "../plugins/permissions/approval";
import type { AgentContext } from "./context";
import type { ApprovalState } from "../plugins/permissions/approval";

/** egress 默认拒绝与 ASK 四态审批：confirmChannel 仅作为布尔兼容适配器。 */
export function setupPermission(ctx: AgentContext): void {
  // 未注入策略时采用默认拒绝：没有显式 allow 规则，任何可推导的外联目标都被挡下。
  ctx.egressPolicy = ctx.options.egressPolicy ?? createEgressPolicy();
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
