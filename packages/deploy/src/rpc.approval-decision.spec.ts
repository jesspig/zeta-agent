import { describe, expect, test } from "bun:test";
import {
  createSharedApproval,
  type ApprovalChannel,
  type ControlFrame,
  type ControlResult,
  type RuntimeProtocol,
} from "@zeta-agent/agent";
import { createRpcDispatcher, type RpcRuntime } from "./rpc";

function runtimeWith(broker: ReturnType<typeof createSharedApproval> | undefined): RpcRuntime {
  const dispatch = async (frame: ControlFrame): Promise<ControlResult> => ({
    type: "control.result",
    ok: true,
    action: frame.action,
  });
  const protocol: RuntimeProtocol = {
    session: { id: "session-rpc", messages: () => [], reset: () => {} },
    control: { dispatch },
    event: { subscribe: () => () => {} },
    dispatch,
  };
  return {
    protocol,
    probes: { readiness: () => true, liveness: () => true, configDigest: () => "digest-rpc" },
    ...(broker === undefined ? {} : { approvalBroker: broker }),
  };
}

describe("RPC approve 消费统一裁决", () => {
  test("approve 复用 control-plane broker，只产出 verdict/decisionId 且不重复消费请求", async () => {
    const seen: string[] = [];
    const channel: ApprovalChannel = {
      async request(request) {
        seen.push(request.requestId);
        return { requestId: request.requestId, replyId: `reply-${request.requestId}`, state: "allowed-once" };
      },
    };
    const broker = createSharedApproval(channel);
    const dispatcher = createRpcDispatcher(runtimeWith(broker));
    const first = await dispatcher.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "approve",
      params: { decisionId: "decision-rpc-1", stage: "plan", tool: "bash", args: {} },
    });
    expect(first.result).toMatchObject({
      state: "allowed-once",
      allowed: true,
      verdict: "ALLOW",
      decisionId: "decision-rpc-1",
    });
    expect(seen).toEqual(["decision-rpc-1"]);
    expect(broker.consumed).toEqual(["decision-rpc-1"]);

    const replay = await dispatcher.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "approve",
      params: { decisionId: "decision-rpc-1", tool: "bash", args: {} },
    });
    expect(replay.result).toMatchObject({ allowed: false, verdict: "DENY", state: "unavailable" });
    expect(seen).toEqual(["decision-rpc-1"]);
  });

  test("无 broker 时 approve fail-closed 并返回 DENY", async () => {
    const dispatcher = createRpcDispatcher(runtimeWith(undefined));
    const response = await dispatcher.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "approve",
      params: { decisionId: "decision-rpc-none", tool: "bash", args: {} },
    });
    expect(response.result).toMatchObject({ allowed: false, verdict: "DENY", decisionId: "decision-rpc-none" });
  });
});
