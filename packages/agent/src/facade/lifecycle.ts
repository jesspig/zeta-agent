import type { AgentContext } from "./context";
import type { ContributionSnapshot } from "./types.plugin";

export function toSnapshots<T>(ctx: AgentContext, registry: {
  snapshot(): readonly {
    readonly name: string;
    readonly value: T;
    readonly realm: symbol;
    readonly order: number;
    readonly replaceable: boolean;
    readonly required: boolean;
  }[];
}, textOf?: (value: T) => string | undefined): ContributionSnapshot[] {
  return registry.snapshot().map((slot) => ({
    name: slot.name,
    text: textOf?.(slot.value),
    value: slot.value,
    order: slot.order,
    realm: slot.realm,
    replaceable: slot.replaceable,
    required: slot.required,
    generation: ctx.pluginGeneration,
  }));
}

export async function drainLeases(ctx: AgentContext): Promise<void> {
  while (ctx.activeRun !== undefined) await ctx.activeRun.promise.catch(() => {});
  await ctx.toolLeases.waitForIdle();
  await ctx.stream.waitForIdle();
}
