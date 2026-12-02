import type { Agent, ConfirmChannel } from "../facade";
import {
  createApprovalBroker,
  type ApprovalBroker,
  type ApprovalChannel,
} from "../plugins/permissions/approval";
import { createRuntimeProtocol, type RuntimeProtocol } from "./protocol";

/**
 * 四种 CLI 形态（TUI/headless/json/RPC）共享的装配入口。
 * control 走统一协议，approval 走同一 ApprovalChannel/broker；TUI 只替换通道实现为界面。
 */
export interface SharedControlPlane {
  readonly protocol: RuntimeProtocol;
  readonly approvalChannel: ApprovalChannel;
  readonly approval: ApprovalBroker;
}

/** confirmChannel 显式作为 broker 的一个 channel，不再保留布尔裁决分叉。 */
function toApprovalChannel(source: ApprovalChannel | ConfirmChannel | undefined): ApprovalChannel | undefined {
  if (source === undefined) return undefined;
  if ("request" in source) return source;
  return {
    async request(request, signal) {
      const approved = await source.confirm({
        stage: request.stage,
        tool: request.tool,
        args: request.args,
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      });
      if (signal?.aborted === true) throw new Error("APPROVAL_CANCELLED");
      return {
        requestId: request.requestId,
        replyId: `confirm-${request.requestId}`,
        state: approved ? "allowed-once" : "rejected",
      };
    },
  };
}

/** 审批 broker 的唯一创建入口；facade / RPC 只接收它产生的实例。 */
export function createSharedApproval(source: ApprovalChannel | ConfirmChannel | undefined): ApprovalBroker {
  return createApprovalBroker(toApprovalChannel(source));
}

export function createSharedControlPlane(
  agent: Agent,
  approvalChannel: ApprovalChannel,
  sharedApproval?: ApprovalBroker
): SharedControlPlane {
  return {
    protocol: createRuntimeProtocol(agent),
    approvalChannel,
    approval: sharedApproval ?? createSharedApproval(approvalChannel),
  };
}
