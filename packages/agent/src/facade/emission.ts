import { randomUUID } from "node:crypto";
import { createDurableEffects, type DurableIntent } from "../plugins/effects/durable";
import type { AgentContext } from "./context";

/** 发射工具集合与 withhold/durable 路径装配；插件可在装配后声明发射工具。 */
export function setupEmission(ctx: AgentContext): void {
  ctx.nextApprovalId = (): string => `approval-${++ctx.approvalSeq}`;
  ctx.nextDecisionId = (): string => `decision-${randomUUID()}`;
  ctx.recomputeEmissionTools = (): void => {
    ctx.emissionTools = new Set([...ctx.baseEmissionTools, ...ctx.pluginEmissionRefs.keys()]);
  };
  ctx.usesDefaultEffects = ctx.injectedEffects === undefined && ctx.emissionPolicy !== "direct";
  ctx.durableEffects = ctx.injectedEffects ?? (ctx.usesDefaultEffects ? createDefaultEmissionEffects(ctx) : undefined);
  ctx.isEmissionTool = (name: string): boolean =>
    ctx.emissionPolicy !== "direct" && ctx.durableEffects !== undefined && ctx.emissionTools.has(name);
}

/** 默认发射效果的 dispatcher：派发时才调用当前回合的原始工具执行。 */
function createDefaultEmissionEffects(ctx: AgentContext) {
  return createDurableEffects(async (intent: DurableIntent) => {
    const payload = intent.payload as {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
    };
    if (ctx.activePipeline === undefined) return { ok: false, error: "TOOL_PIPELINE_UNAVAILABLE" };
    try {
      if (ctx.activeSignal?.aborted === true) throw new Error("ABORTED");
      // commit 阶段仍走统一管线（权限/审批/钩子/cleanup），但不再二次 enqueue。
      ctx.dispatchingEmission = true;
      const result = await ctx.activePipeline.runToolCall({
        id: `emission:${payload.tool}:${intent.key}`,
        tool: payload.tool,
        input: payload.args,
      });
      if (result.isError === true) {
        return { ok: false, error: String(result.reason ?? "EMISSION_FAILED") };
      }
      return result.output;
    } catch (error) {
      // 与基线 executeToolCalls 的 catch 一致：异常转成结构化失败结果，保持工具对外契约零回归。
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      ctx.dispatchingEmission = false;
    }
  });
}
