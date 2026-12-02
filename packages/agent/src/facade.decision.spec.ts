import { describe, expect, test } from "bun:test";
import { createAuditSink } from "@zeta-agent/security";
import { createAgent, authorizeToolCall, createSharedControlPlane } from "./index";
import type { ApprovalChannel } from "./plugins/permissions/approval";
import type { Capabilities, ExecutionBackend } from "@zeta-agent/security";
import { createPermissionGate, type PermissionGate } from "./plugins/permissions/guard";
import type { PermissionPolicy } from "./plugins/permissions/policy";

function gateFor(behavior: "ALLOW" | "ASK" | "DENY", reason?: string): PermissionGate {
  const gate = createPermissionGate();
  gate.declareTools([{ tool: "probe", stages: ["plan"] }]);
  gate.addBeforeToolCall((_context, next) => next(reason === undefined
    ? { behavior }
    : { behavior, reason }));
  return gate;
}

function activeBackend(): ExecutionBackend {
  const capabilities: Capabilities = {
    isolation: "active",
    seccomp: "active",
    fsConfinement: "active",
    auditSink: "active",
    egressDefaultDeny: "active",
  };
  return {
    name: "decision-active-backend",
    capabilities: () => ({ ...capabilities }),
    run: async () => ({ exitCode: 0, stdout: "", stderr: "", isolated: null }),
    dispose: () => {},
  };
}

describe("权限单一裁决：DecisionEnvelope", () => {
  test("gate=ALLOW + policy=DENY 必须 DENY，且执行路径不短路 policy", async () => {
    const policy: PermissionPolicy = {
      kind: "rule",
      rule: { effect: "DENY", tool: "probe", reason: "policy-block" },
    };
    const subject = { stage: "plan", tool: "probe", input: {} };
    const envelope = await authorizeToolCall({
      subject,
      decisionId: "decision-allows-deny",
      policy,
      gate: (input) => gateFor("ALLOW", "gate-allows").authorize(input.stage, input.tool, input.input),
    });
    expect(envelope.capability.behavior).toBe("ALLOW");
    expect(envelope.policy.behavior).toBe("DENY");
    expect(envelope.verdict).toBe("DENY");
    expect(envelope.reasons).toContain("policy-block");

    let executed = 0;
    const agent = createAgent({
      includeBuiltins: false,
      permissionGate: gateFor("ALLOW", "gate-allows"),
      permissionPolicy: policy,
    });
    agent.api.registerTool({
      name: "probe",
      description: "probe",
      parameters: [],
      execute: () => {
        executed += 1;
        return "should-not-run";
      },
    } as never);
    const result = await agent.runTool({ name: "probe", execute: () => "side-channel" });
    expect(result.ok).toBe(false);
    expect(executed).toBe(0);
    expect(agent.decisionEnvelopes()[0]?.verdict).toBe("DENY");
  });

  test("bypass 只跳过非免疫 ASK，绝不短路免疫 DENY", async () => {
    const immune: PermissionPolicy = {
      kind: "rule",
      rule: { effect: "DENY", tool: "probe", bypassImmune: true, reason: "immune-deny" },
    };
    const denied = await authorizeToolCall({
      subject: { stage: "plan", tool: "probe", input: {} },
      decisionId: "decision-immune",
      policy: immune,
      gate: (input) => gateFor("ASK", "soft-ask").authorize(input.stage, input.tool, input.input),
      bypass: true,
    });
    expect(denied.verdict).toBe("DENY");
    expect(denied.reasons).toContain("immune-deny");
    expect(denied.approval).toBeUndefined();

    const soft = await authorizeToolCall({
      subject: { stage: "plan", tool: "probe", input: {} },
      decisionId: "decision-soft-ask",
      policy: { kind: "rule", rule: { effect: "ASK", tool: "probe", reason: "soft-ask" } },
      bypass: true,
    });
    expect(soft.approval).toBeUndefined();
    expect(soft.verdict).toBe("PASSTHROUGH");

    const normal = await authorizeToolCall({
      subject: { stage: "plan", tool: "probe", input: {} },
      decisionId: "decision-normal-ask",
      policy: { kind: "rule", rule: { effect: "ASK", tool: "probe", reason: "soft-ask" } },
      requestApproval: async (request) => ({
        state: "allowed-once", allowed: true, requestId: request.requestId, replyId: "reply-1",
      }),
    });
    expect(normal.verdict).toBe("ALLOW");
    expect(normal.approval?.state).toBe("allowed-once");
  });

  test("facade 只消费 control-plane 创建的 broker：ASK 请求落在同一实例的 consumed", async () => {
    const seen: string[] = [];
    const channel: ApprovalChannel = {
      async request(request) {
        seen.push(request.requestId);
        return { requestId: request.requestId, replyId: "reply-shared", state: "allowed-once" };
      },
    };
    const plane = createSharedControlPlane({} as never, channel);
    let executed = 0;
    const agent = createAgent({
      includeBuiltins: false,
      permissionGate: gateFor("ASK", "need-approval"),
      approvalChannel: channel,
      approvalBroker: plane.approval,
      securityBackend: activeBackend(),
    });
    agent.api.registerTool({
      name: "probe",
      description: "probe",
      parameters: [],
      execute: () => {
        executed += 1;
        return "approved";
      },
    } as never);
    const result = await agent.runTool({ name: "probe", execute: () => {
      executed += 1;
      return "approved";
    } });
    expect(result.ok).toBe(true);
    expect(executed).toBe(1);
    const envelope = agent.decisionEnvelopes()[0];
    expect(envelope?.verdict).toBe("ALLOW");
    const decisionId = envelope?.decisionId ?? "";
    expect(seen).toEqual([decisionId]);
    expect(plane.approval.consumed).toEqual([decisionId]);
  });

  test("decisionId 对应唯一审计记录；egress 否决也只产生一条决策记录", async () => {
    const sink = createAuditSink();
    const agent = createAgent({
      includeBuiltins: false,
      auditSink: sink,
      permissionGate: gateFor("ASK", "need-approval"),
    });
    agent.api.registerTool({ name: "probe", description: "probe", parameters: [], execute: () => "x" } as never);
    await agent.runTool({ name: "probe", execute: () => "x" });
    const first = agent.decisionEnvelopes()[0];
    expect(first?.verdict).toBe("DENY");
    const firstRecords = sink.entries.filter((entry) => entry.record.causalId === first?.decisionId);
    expect(firstRecords).toHaveLength(1);
    expect(firstRecords[0]?.record.decision).toBe("PERMISSION_CANCELLED");

    let turn = 0;
    const egressAgent = createAgent({
      includeBuiltins: false,
      auditSink: sink,
      allowTextToolMarkers: true,
      streamFn: async function* () {
        turn += 1;
        if (turn === 1) {
          yield `@@TOOL:net:${JSON.stringify({ url: "https://blocked.test/x" })}@@`;
          return;
        }
        yield "done";
      },
    });
    egressAgent.api.registerTool({ name: "net", description: "net", parameters: [], execute: () => "x" } as never);
    await egressAgent.prompt("go");
    const egressDecision = egressAgent.decisionEnvelopes()[0];
    expect(egressDecision?.verdict).toBe("DENY");
    expect(egressDecision?.egress.status).toBe("denied");
    const egressRecords = sink.entries.filter((entry) => entry.record.causalId === egressDecision?.decisionId);
    expect(egressRecords).toHaveLength(1);
    expect(egressRecords[0]?.record.decision).toBe("EGRESS_DENIED");
  });
});
