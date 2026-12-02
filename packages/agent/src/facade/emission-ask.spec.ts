import { describe, expect, test } from "bun:test";
import { createAgent } from "../facade";
import type { AgentStreamChunk } from "../facade";
import type { ApprovalChannel } from "../plugins/permissions/approval";
import type { AgentOptions } from "./types.agent";
import { TOOL_DECISION_CODES } from "./types.stream";

function emissionAgent(options: {
  readonly approvalChannel?: ApprovalChannel;
  readonly permissionPolicy?: AgentOptions["permissionPolicy"];
}) {
  let turn = 0;
  let executions = 0;
  const agent = createAgent({
    includeBuiltins: false,
    ...options,
    streamFn: async function* (): AsyncIterable<AgentStreamChunk> {
      turn += 1;
      if (turn === 1) {
        yield { type: "tool_call", id: "c1", name: "write", arguments: '{"path":"/tmp/remed.txt","content":"x"}' };
        return;
      }
      yield "done";
    },
  });
  agent.api.registerTool({
    name: "write",
    description: "write",
    parameters: [],
    execute: () => { executions += 1; return "WRITTEN"; },
  } as never);
  return { agent, executions: () => executions };
}

describe("默认发射工具走 ASK", () => {
  test("默认 write 请求审批，批准后走真实 commit 派发", async () => {
    const requests: string[] = [];
    const channel: ApprovalChannel = {
      async request(request) {
        requests.push(request.tool);
        return { requestId: request.requestId, replyId: "reply-1", state: "allowed-once" };
      },
    };
    const { agent, executions } = emissionAgent({ approvalChannel: channel });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(true);
    expect(requests).toEqual(["write"]);
    expect(executions()).toBe(1);
    const envelope = agent.decisionEnvelopes()[0];
    expect(envelope?.policy).toMatchObject({ behavior: "ASK", reason: "EMISSION_CONFIRM_REQUIRED" });
    expect(envelope?.approval).toMatchObject({ state: "allowed-once", allowed: true });
    expect(envelope?.verdict).toBe("ALLOW");
    expect(agent.emissionReceipts()).toHaveLength(1);
  });

  test("无审批通道时默认 write fail-closed，返回 TOOL_ASK_REQUIRED 且不执行", async () => {
    const { agent, executions } = emissionAgent({});
    const result = await agent.prompt("go");
    expect(result.ok).toBe(true);
    expect(executions()).toBe(0);
    expect(agent.emissionReceipts()).toHaveLength(0);
    const envelope = agent.decisionEnvelopes()[0];
    expect(envelope?.verdict).toBe("DENY");
    expect(envelope?.reasons.some((reason) => reason.includes("UNAVAILABLE"))).toBe(true);
    const toolResult = result.messages.find((message) => message.role === "toolResult");
    expect(JSON.stringify(toolResult?.content)).toContain(TOOL_DECISION_CODES.ASK_REQUIRED);
  });

  test("显式策略完全接管默认 ASK，不再要求审批", async () => {
    const { agent, executions } = emissionAgent({
      permissionPolicy: { kind: "rule", rule: { effect: "ALLOW", tool: "write" } },
    });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(true);
    expect(executions()).toBe(1);
    const envelope = agent.decisionEnvelopes()[0];
    expect(envelope?.policy.behavior).toBe("ALLOW");
    expect(envelope?.approval).toBeUndefined();
  });
});
