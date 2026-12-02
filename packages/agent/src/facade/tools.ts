import {
  createToolLeaseManager,
  createToolPipeline,
  inputSchemaFromParameters,
  type AfterToolCallHook,
  type BatchContext,
  type BeforeToolCallHook,
  type ToolAuditEvent,
  type ToolDescriptor,
  type ToolPublisher,
  type ToolRegistry,
} from "@zeta-agent/agent-framework";
import { stableHash } from "./egress";
import { authorizeToolCall, type DecisionEnvelope } from "./permission";
import { readGateDecision } from "./plugin-review";
import { TOOL_DECISION_CODES } from "./types.stream";
import type { AgentContext } from "./context";

/** 兼容文本标记解析后，工具结果仅回传本地执行信息，不重新进入模型。 */
export const NO_TOOL_RESULT = "";

function decisionAuditName(decision: DecisionEnvelope): string {
  if (decision.verdict === "DENY") {
    if (decision.quota.status === "denied") return "QUOTA_DENIED";
    if (decision.egress.status === "denied") return "EGRESS_DENIED";
    if (decision.approval !== undefined && decision.approval.allowed !== true) return "PERMISSION_CANCELLED";
    return "PERMISSION_DENIED";
  }
  if (decision.approval?.allowed === true) return "ASK_APPROVED";
  return `DECISION_${decision.verdict}`;
}

/** 统一工具域：模型工具与 runTool 共用 registry/hooks/审计/effects/leases。 */
export function setupToolDomain(ctx: AgentContext): void {
  ctx.toolLeases = createToolLeaseManager();
  /** 发射工具 callId → durable key，commit 后由 publisher 回填真实结果。 */
  ctx.emissionSlots = new Map<string, string>();
  ctx.commitPromise = undefined;
  ctx.committed = undefined;
  ctx.decisionEnvelopes = (): readonly DecisionEnvelope[] => Object.freeze([...ctx.decisions.values()]);

  ctx.auditTool = (event: ToolAuditEvent): void => {
    const decision = event.reason.includes("TOOL_INPUT_")
      ? "TOOL_INPUT_REJECTED"
      : event.reason === "TOOL_TIMEOUT_UNKNOWN"
        ? "TOOL_OUTCOME_UNKNOWN"
        : event.reason.startsWith("TOOL_TIMEOUT")
          ? "TOOL_TIMEOUT"
          : "TOOL_REJECTED";
    ctx.recordAudit(event.tool, stableHash(JSON.stringify(event.args)), decision, event.reason, event.call.id);
  };

  /** 工具声明（builtin/plugin/loadout/MCP）投影为真实执行 schema。 */
  function descriptorFor(
    tool: import("@zeta-agent/agent-framework").PluginTool,
    options: { readonly verify?: (signal?: AbortSignal) => void | Promise<void> } = {}
  ): ToolDescriptor {
    return {
      name: tool.name,
      inputSchema: inputSchemaFromParameters(tool.parameters),
      execute: async (args, exec) => {
        if (exec.signal?.aborted === true) throw new Error("ABORTED");
        if (options.verify !== undefined) await options.verify(exec.signal);
        const digest = stableHash(JSON.stringify(args));
        exec.onUpdate(`executing ${tool.name}`);
        if (ctx.isEmissionTool(tool.name) && ctx.durableEffects !== undefined && !ctx.dispatchingEmission) {
          const key = `${tool.name}:${digest}`;
          const decision = ctx.decisionByDigest.get(key);
          ctx.decisionByDigest.delete(key);
          if (decision !== undefined) ctx.emissionDecisions.set(key, decision);
          if (decision === undefined || (decision.verdict !== "ALLOW" && decision.verdict !== "PASSTHROUGH")) {
            throw new Error(TOOL_DECISION_CODES.DENIED);
          }
          ctx.durableEffects.enqueue(tool.name, key, {
            tool: tool.name,
            args,
            ...(decision.egress.status === "allowed" ? { target: decision.egress.target } : {}),
          });
          ctx.recordAudit(tool.name, digest, "EMISSION_WITHHELD", key, decision.decisionId);
          return { ok: true, withheld: true, tool: tool.name, key };
        }
        return (tool.execute as (input: never, signal?: AbortSignal) => unknown)(args as never, exec.signal);
      },
    };
  }
  ctx.descriptorFor = descriptorFor;

  ctx.runToolDescriptors = new Map<string, ToolDescriptor>();
  const pipelineRegistry: ToolRegistry = {
    registerTool(tool) {
      if (ctx.runToolDescriptors.has(tool.name)) throw new Error("TOOL_DUPLICATE");
      ctx.runToolDescriptors.set(tool.name, tool);
      return () => {
        ctx.runToolDescriptors.delete(tool.name);
      };
    },
    getTool(name) {
      const transient = ctx.runToolDescriptors.get(name);
      if (transient !== undefined) return transient;
      const scoped = ctx.dispatchScope.getStore()?.tools.get(name);
      if (scoped !== undefined) return scoped;
      const loadout = ctx.declaredLoadout.get(name);
      if (loadout !== undefined) return descriptorFor(loadout);
      const plugin = ctx.pluginTools.get(name);
      if (plugin !== undefined) return descriptorFor(plugin.tool);
      const builtin = ctx.toolDefinitions.find((item) => item.name === name);
      return builtin === undefined ? undefined : descriptorFor(builtin);
    },
    get size() {
      const names = new Set([
        ...ctx.runToolDescriptors.keys(),
        ...ctx.declaredLoadout.keys(),
        ...ctx.pluginTools.keys(),
        ...ctx.toolDefinitions.map((item) => item.name),
      ]);
      return names.size;
    },
  };
  ctx.pipelineRegistry = pipelineRegistry;

  const publisher: ToolPublisher = async (result) => {
    // commit 派发阶段再次进入管线时不得等待自己尚未完成的 commit。
    if (ctx.dispatchingEmission || ctx.emissionSlots.size === 0 || ctx.durableEffects === undefined) return result;
    if (ctx.committed === undefined) {
      if (ctx.commitPromise === undefined) ctx.commitPromise = ctx.durableEffects.commit();
      const receipts = await ctx.commitPromise;
      // 回填必须查全部历史回执：重复 enqueue 命中已 settle 的幂等键时本次 commit 为空，
      // 但调用方仍应拿回第一次执行的真实结果，而不是停在 withheld 占位值。
      ctx.committed = new Map(ctx.durableEffects.receipts().map((receipt: import("../plugins/effects/durable").Receipt) => [receipt.key, receipt]));
      for (const receipt of receipts as readonly import("../plugins/effects/durable").Receipt[]) {
        if (!receipt.ok) ctx.tenantScope?.quota.release(1);
        ctx.recordAudit(
          receipt.kind,
          receipt.key,
          receipt.ok ? "EMISSION_DISPATCHED" : "EMISSION_FAILED",
          receipt.ok ? "OK" : "FAILED",
          receipt.key
        );
      }
    }
    if (!ctx.usesDefaultEffects) return result;
    const key = ctx.emissionSlots.get(result.callId);
    if (key !== undefined) ctx.emissionDecisions.delete(key);
    const receipt = key === undefined ? undefined : ctx.committed.get(key);
    if (receipt === undefined) return result;
    const value = receipt.value;
    const failed = typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false;
    const content = receipt.ok
      ? value === undefined ? NO_TOOL_RESULT : value
      : { ok: false, error: "EMISSION_DISPATCH_FAILED", key };
    const message = result.message ?? {
      role: "toolResult" as const,
      content,
      toolCallId: result.callId,
      toolName: result.tool ?? "",
    };
    return {
      ...result,
      isError: !receipt.ok || failed,
      output: content,
      message: { ...message, content },
    };
  };
  ctx.publisher = publisher;

  const before: BeforeToolCallHook = async (input, toolSignal) => {
    let name = input.tool;
    let args = input.args;
    if (toolSignal?.aborted === true || ctx.activeSignal?.aborted === true) {
      return { block: true, reason: "ABORTED" };
    }
    const startEvent = {
      type: "tool_execution_start" as const, toolCallId: input.call.id, toolName: name, args,
    };
    await ctx.hookRun("beforeToolCall", startEvent, toolSignal ?? ctx.activeSignal, { failClosed: true });
    await ctx.hookRun("wrap", startEvent, toolSignal ?? ctx.activeSignal, { failClosed: true });
    // before 钩子只提供 capability 证据与 args 覆盖；是否放行由唯一裁决包决定。
    const hookDecision = readGateDecision(startEvent);
    if (hookDecision !== undefined && hookDecision.args !== null && typeof hookDecision.args === "object") {
      args = { ...(args as Record<string, unknown>), ...hookDecision.args };
    }
    const argsDigest = stableHash(JSON.stringify(args));
    const decisionKey = `${name}:${argsDigest}`;
    const subject = { stage: ctx.permission.stage, tool: name, input: args };
    const quota = ctx.tenantScope?.quota;
    const quotaActive = quota !== undefined && ctx.isEmissionTool(name)
      && ctx.durableEffects !== undefined && !ctx.dispatchingEmission;
    // commit 派发阶段复用 enqueue 时的裁决包：同一工具调用只裁决/审批一次。
    const cached = ctx.dispatchingEmission ? ctx.emissionDecisions.get(decisionKey) : undefined;
    const decision = cached ?? await authorizeToolCall({
      subject,
      decisionId: ctx.nextDecisionId(),
      policy: ctx.permission.policy,
      gate: ctx.permission.gate,
      ...(hookDecision === undefined ? {} : { hookDecision }),
      egressPolicy: ctx.egressPolicy,
      ...(quotaActive && quota !== undefined
        ? { quota: {
            check: (request: { readonly tool: string; readonly tokens: number }) => quota.check(request),
            reserve: (request: { readonly tool: string; readonly tokens: number }) => quota.reserve(request),
          } }
        : {}),
      bypass: ctx.permission.bypass,
      requestApproval: (request, signal) => ctx.resolveApproval(request, signal ?? toolSignal ?? ctx.activeSignal),
      signal: toolSignal ?? ctx.activeSignal,
    });
    ctx.decisions.set(input.call.id, decision);
    ctx.decisionByDigest.set(`${name}:${argsDigest}`, decision);
    ctx.recordAudit(
      name,
      argsDigest,
      decisionAuditName(decision),
      stableHash(JSON.stringify(decision.evidence)),
      decision.decisionId
    );
    if (decision.verdict === "DENY") {
      const code = decision.approval !== undefined && decision.approval.allowed !== true
        ? TOOL_DECISION_CODES.ASK_REQUIRED
        : TOOL_DECISION_CODES.DENIED;
      const detail = decision.reasons.length > 0 ? decision.reasons.join("; ") : code;
      const reason = `${code}: ${detail} [${decision.decisionId}]`;
      ctx.fiberLogger.warn(`PERMISSION_DENIED stage=${ctx.permission.stage} tool=${name} reason=${reason}`);
      ctx.decisionByDigest.delete(`${name}:${argsDigest}`);
      if (decision.egress.status === "denied" && ctx.isEmissionTool(name)) {
        const key = `${name}:${argsDigest}`;
        ctx.failedEmissionReceipts.push({ kind: name, key, ok: false, value: { error: "EGRESS_DENIED" } });
      }
      if (decision.quota.status === "allowed") ctx.tenantScope?.quota.release(1);
      return { block: true, reason: `PERMISSION_DENIED: ${reason}` };
    }
    if (ctx.isEmissionTool(name) && ctx.durableEffects !== undefined && !ctx.dispatchingEmission) {
      ctx.emissionSlots.set(input.call.id, `${name}:${argsDigest}`);
    }
    return {};
  };
  ctx.before = before;

  const after: AfterToolCallHook = async (input, toolSignal) => {
    const name = input.call.tool ?? input.call.name ?? "";
    const overrides: Record<string, unknown> = {};
    const capture = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      const record = value as Record<string, unknown>;
      for (const key of ["content", "details", "structuredContent", "usage"] as const) {
        if (key in record) overrides[key] = record[key];
      }
      if (typeof record.isError === "boolean") overrides.isError = record.isError;
      if (typeof record.terminate === "boolean") overrides.terminate = record.terminate;
    };
    if (!ctx.isEmissionTool(name)) {
      const args = input.call.input ?? input.call.args ?? {};
      const argsDigest = stableHash(JSON.stringify(args));
      ctx.recordAudit(
        name,
        argsDigest,
        input.isError ? "TOOL_FAILED" : "TOOL_EXECUTED",
        stableHash(JSON.stringify(input.output ?? "")),
        input.call.id
      );
    }
    const endEvent = {
      type: "tool_execution_end" as const,
      toolCallId: input.call.id,
      toolName: name,
      result: input.output,
      isError: input.isError,
    };
    const accumulator = { event: endEvent, overrides };
    await ctx.hookRun("afterToolCall", accumulator, toolSignal ?? ctx.activeSignal, { failClosed: true });
    capture(accumulator.overrides);
    await ctx.hookRun("wrap", endEvent, toolSignal ?? ctx.activeSignal, { failClosed: true, reverse: true });
    return overrides;
  };
  ctx.after = after;

  const toolContext: BatchContext = {
    registry: pipelineRegistry,
    audit: ctx.auditTool,
    toolLeases: ctx.toolLeases,
    beforeToolCall: before,
    afterToolCall: after,
    publisher,
    timeoutMs: ctx.options.toolTimeoutMs,
    timeoutConfirmationMs: ctx.options.toolTimeoutConfirmationMs,
    get signal() {
      return ctx.activeSignal;
    },
  };
  ctx.toolContext = toolContext;
  ctx.activePipeline = createToolPipeline(toolContext);
}
