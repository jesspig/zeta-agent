import { randomUUID } from "node:crypto";
import { createDurableEffects, type DurableIntent } from "../plugins/effects/durable";
import type { AgentContext } from "./context";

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

function createDefaultEmissionEffects(ctx: AgentContext) {
  return createDurableEffects(async (intent: DurableIntent) => {
    const payload = intent.payload as {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
    };
    if (ctx.activePipeline === undefined) return { ok: false, error: "TOOL_PIPELINE_UNAVAILABLE" };
    try {
      if (ctx.activeSignal?.aborted === true) throw new Error("ABORTED");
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
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      ctx.dispatchingEmission = false;
    }
  });
}
