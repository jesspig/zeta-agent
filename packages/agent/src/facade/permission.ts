import { randomUUID } from "node:crypto";
import { createPermissionGuard, type PermissionBehavior, type PermissionVerdict } from "@zeta-agent/agent-framework";
import type { EgressPolicy } from "@zeta-agent/security";
import type { ApprovalDecision, ApprovalRequest } from "../plugins/permissions/approval";
import type { PermissionGate } from "../plugins/permissions/guard";
import { evaluatePermissionPolicy, type PermissionPolicy, type PermissionSubject } from "../plugins/permissions/policy";
import { checkEgress, type EgressVerdict } from "./egress";

const guard = createPermissionGuard();

interface QuotaRequest {
  readonly tool: string;
  readonly tokens: number;
}

interface QuotaProbe {
  check(request: QuotaRequest): boolean;
  reserve(request: QuotaRequest): boolean;
}

export interface QuotaVerdict {
  readonly status: "none" | "allowed" | "denied";
  readonly reason?: string;
}

type DecisionSource = "capability" | "policy" | "approval" | "egress" | "quota";

export interface DecisionEvidence {
  readonly source: DecisionSource;
  readonly behavior: PermissionBehavior;
  readonly reason?: string;
}

/** 一次工具调用的完整裁决；下游只消费 verdict 与 decisionId，不再自行否决。 */
export interface DecisionEnvelope {
  readonly decisionId: string;
  readonly subject: PermissionSubject;
  readonly capability: PermissionVerdict;
  readonly policy: PermissionVerdict;
  readonly approval: ApprovalDecision | undefined;
  readonly egress: EgressVerdict;
  readonly quota: QuotaVerdict;
  readonly verdict: PermissionBehavior;
  readonly reasons: readonly string[];
  readonly evidence: readonly DecisionEvidence[];
}

interface HookVerdict {
  readonly block?: boolean;
  readonly terminate?: boolean;
  readonly reason?: string;
}

export interface DecisionInput {
  readonly subject: PermissionSubject;
  readonly decisionId?: string;
  readonly policy?: PermissionPolicy;
  /** 纯数据门禁；声明与钩子都在此处求值，不再有第二个裁决函数。 */
  readonly gate?: PermissionGate;
  readonly hookDecision?: HookVerdict;
  readonly egressPolicy?: EgressPolicy;
  readonly quota?: QuotaProbe;
  readonly quotaTokens?: number;
  readonly bypass?: boolean;
  readonly requestApproval?: (request: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>;
  readonly signal?: AbortSignal;
}

function evidenceOf(source: DecisionSource, behavior: PermissionBehavior, reason?: string): DecisionEvidence {
  return reason === undefined ? { source, behavior } : { source, behavior, reason };
}

function normalizeHook(decision: HookVerdict | undefined): PermissionVerdict {
  if (decision === undefined) return { behavior: "PASSTHROUGH" };
  if (decision.block !== true && decision.terminate !== true) return { behavior: "PASSTHROUGH" };
  return decision.reason === undefined
    ? { behavior: "DENY" }
    : { behavior: "DENY", reason: decision.reason };
}

/** 唯一的工具裁决入口：capability（声明 + 钩子）、policy、审批、egress、quota 全部在此合并。 */
export async function authorizeToolCall(input: DecisionInput): Promise<DecisionEnvelope> {
  const { subject, decisionId = `decision-${randomUUID()}`, bypass = false } = input;
  const args = subject.input ?? {};
  const reasons: string[] = [];
  const addReason = (reason: string | undefined): void => {
    if (reason === undefined || reason.length === 0 || reasons.includes(reason)) return;
    reasons.push(reason);
  };

  const gate = input.gate;
  const gateDecisions: PermissionVerdict[] = [];
  if (gate !== undefined) {
    const declared = gate.declarations.some(
      (item) => item.tool === subject.tool && item.stages.includes(subject.stage)
    );
    gateDecisions.push(declared
      ? { behavior: "ALLOW" }
      : { behavior: "DENY", reason: `STAGE_TOOL_UNDECLARED: ${subject.tool}@${subject.stage}` });
    const context = { stage: subject.stage, tool: subject.tool, input: args };
    for (const hook of [...gate.hooks]) {
      let advanced = false;
      await hook(context, (decision) => {
        if (advanced) throw new Error("BEFORE_TOOL_CALL_NEXT_TWICE");
        advanced = true;
        gateDecisions.push(decision);
      });
    }
  }
  const capability = guard.evaluate([...gateDecisions, normalizeHook(input.hookDecision)], { bypass });
  const policyVerdict: PermissionVerdict = input.policy === undefined
    ? { behavior: "PASSTHROUGH" }
    : evaluatePermissionPolicy(input.policy, subject);
  const merged = guard.evaluate([capability, policyVerdict], { bypass });
  const evidence: DecisionEvidence[] = [
    evidenceOf("capability", capability.behavior, capability.reason),
    evidenceOf("policy", policyVerdict.behavior, policyVerdict.reason),
  ];
  addReason(capability.reason);
  addReason(policyVerdict.reason);

  let verdict: PermissionBehavior = merged.behavior;
  let approval: ApprovalDecision | undefined;
  if (verdict === "ASK") {
    const request: ApprovalRequest = {
      requestId: decisionId,
      stage: subject.stage,
      tool: subject.tool,
      args,
      ...(merged.reason === undefined ? {} : { reason: merged.reason }),
    };
    approval = input.requestApproval === undefined
      ? { state: "unavailable", allowed: false, requestId: decisionId, reason: "APPROVAL_BROKER_UNAVAILABLE" }
      : await input.requestApproval(request, input.signal);
    if (approval.allowed === true) {
      verdict = "ALLOW";
    } else {
      verdict = "DENY";
      addReason(approval.reason ?? `APPROVAL_${approval.state}`);
    }
    evidence.push(evidenceOf("approval", verdict, approval.reason));
  }

  const egress: EgressVerdict = input.egressPolicy === undefined
    ? { status: "none" }
    : checkEgress(args, input.egressPolicy);
  evidence.push(evidenceOf(
    "egress",
    egress.status === "denied" ? "DENY" : egress.status === "allowed" ? "ALLOW" : "PASSTHROUGH",
    egress.status === "denied" ? "EGRESS_DENIED" : undefined
  ));
  if (egress.status === "denied") {
    verdict = "DENY";
    addReason("EGRESS_DENIED");
  }

  let quota: QuotaVerdict = { status: "none" };
  if (input.quota !== undefined && verdict !== "DENY") {
    const request: QuotaRequest = { tool: subject.tool, tokens: input.quotaTokens ?? 1 };
    quota = input.quota.check(request) && input.quota.reserve(request)
      ? { status: "allowed" }
      : { status: "denied", reason: "QUOTA_EXHAUSTED" };
    evidence.push(evidenceOf("quota", quota.status === "denied" ? "DENY" : "ALLOW", quota.reason));
    if (quota.status === "denied") {
      verdict = "DENY";
      addReason("QUOTA_EXHAUSTED");
    }
  }

  return { decisionId, subject, capability, policy: policyVerdict, approval, egress, quota, verdict, reasons, evidence };
}
