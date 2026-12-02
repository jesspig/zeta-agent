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
import { checkEgress, stableHash } from "./egress";
import { authorizeToolCall } from "./permission";
import { readGateDecision } from "./plugin-review";
import type { AgentContext } from "./context";

/** 兼容文本标记解析后，工具结果仅回传本地执行信息，不重新进入模型。 */
export const NO_TOOL_RESULT = "";

/** 统一工具域：模型工具与 runTool 共用 registry/hooks/审计/effects/leases。 */
export function setupToolDomain(ctx: AgentContext): void {
  ctx.toolLeases = createToolLeaseManager();
  /** 发射工具 callId → durable key，commit 后由 publisher 回填真实结果。 */
  ctx.emissionSlots = new Map<string, string>();
  ctx.commitPromise = undefined;
  ctx.committed = undefined;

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
          const quota = ctx.tenantScope?.quota;
          if (quota !== undefined) {
            const request = { tool: tool.name, tokens: 1 };
            if (!quota.check(request) || !quota.reserve(request)) {
              ctx.recordAudit(tool.name, digest, "QUOTA_DENIED", "QUOTA_EXHAUSTED", key);
              throw new Error("QUOTA_EXHAUSTED");
            }
          }
          const verdict = checkEgress(args, ctx.egressPolicy);
          ctx.durableEffects.enqueue(tool.name, key, {
            tool: tool.name,
            args,
            ...(verdict.status === "allowed" ? { target: verdict.target } : {}),
          });
          ctx.recordAudit(tool.name, digest, "EMISSION_WITHHELD", key, "pending");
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
    const argsDigest = stableHash(JSON.stringify(args));
    if (toolSignal?.aborted === true || ctx.activeSignal?.aborted === true) {
      return { block: true, reason: "ABORTED" };
    }
    const subject = { stage: ctx.permissionStage, tool: name, input: args };
    const decision = await authorizeToolCall(
      subject,
      ctx.permissionPolicy,
      ctx.permissionGate === undefined ? undefined : (s) => ctx.permissionGate!.authorize(s.stage, s.tool, s.input)
    );
    if (decision.behavior !== "ALLOW") {
      const reason = decision.reason ?? "PERMISSION_DENIED";
      const approved = decision.behavior === "ASK"
        ? (await ctx.resolveApproval(ctx.permissionStage, name, args, reason, toolSignal)).approved
        : false;
      if (!approved) {
        const decisionName = decision.behavior === "ASK" ? "PERMISSION_CANCELLED" : "PERMISSION_DENIED";
        ctx.recordAudit(name, argsDigest, decisionName, reason, input.call.id);
        ctx.fiberLogger.warn(`${decisionName} stage=${ctx.permissionStage} tool=${name} reason=${reason}`);
        return { block: true, reason: `PERMISSION_DENIED: ${reason}` };
      }
      ctx.recordAudit(name, argsDigest, "ASK_APPROVED", reason, input.call.id);
    }
    const egress = checkEgress(args, ctx.egressPolicy);
    if (egress.status === "denied") {
      const key = `${name}:${argsDigest}`;
      ctx.recordAudit(name, argsDigest, "EGRESS_DENIED", "EGRESS_DENIED", input.call.id);
      if (ctx.isEmissionTool(name)) {
        ctx.failedEmissionReceipts.push({ kind: name, key, ok: false, value: { error: "EGRESS_DENIED" } });
      }
      return { block: true, reason: "EGRESS_DENIED" };
    }
    if (ctx.isEmissionTool(name) && ctx.durableEffects !== undefined && !ctx.dispatchingEmission) {
      ctx.emissionSlots.set(input.call.id, `${name}:${argsDigest}`);
    }
    const startEvent = {
      type: "tool_execution_start" as const, toolCallId: input.call.id, toolName: name, args,
    };
    await ctx.hookRun("beforeToolCall", startEvent, toolSignal ?? ctx.activeSignal, { failClosed: true });
    await ctx.hookRun("wrap", startEvent, toolSignal ?? ctx.activeSignal, { failClosed: true });
    // T-23：beforeToolCall 链返回的 GateDecision 在此统一裁决——
    // block/terminate 拒绝执行（无工具调用 → turn 自然终止，即 terminate 语义）；
    // args 覆盖后续管线（egress/emission）的参数视图。
    const gate = readGateDecision(startEvent);
    if (gate !== undefined) {
      if (gate.args !== null && typeof gate.args === "object") {
        args = { ...(args as Record<string, unknown>), ...gate.args };
      }
      if (gate.block === true || gate.terminate === true) {
        const reason = gate.reason ?? "GATE_DECISION";
        ctx.recordAudit(name, stableHash(JSON.stringify(args)), "GATE_DENIED", reason, input.call.id);
        return { block: true, reason };
      }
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
