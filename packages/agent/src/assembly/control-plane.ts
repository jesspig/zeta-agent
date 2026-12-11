import type { Agent, ConfirmChannel } from "../facade";
import {
  createApprovalBroker,
  type ApprovalBroker,
  type ApprovalChannel,
} from "../plugins/permissions/approval";
import { createRuntimeProtocol, type RuntimeProtocol } from "./protocol";

export interface SharedControlPlane {
  readonly protocol: RuntimeProtocol;
  readonly approvalChannel: ApprovalChannel;
  readonly approval: ApprovalBroker;
}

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
