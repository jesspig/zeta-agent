import {
  createBudgetTracker,
  createFileWorkspaceStore,
  createMemoryWorkspaceStore,
  createOffloader,
  createSessionSurface,
  resolveCompactionBudget,
  type CompactionBudget,
} from "@zeta-agent/agent-framework";
import { stableHash } from "./egress";
import type { AgentContext } from "./context";
import type { AgentCompactionHandle } from "./types.agent";

export function setupCompaction(ctx: AgentContext): void {
  const compactionOptions = ctx.compactionOptions;
  const compactionBudget: CompactionBudget | undefined = compactionOptions === undefined
    ? undefined
    : compactionOptions.maxOutputBytes === undefined && compactionOptions.mode === undefined
      ? compactionOptions.budget
      : resolveCompactionBudget({
          totalContextLimit: compactionOptions.budget.totalContextLimit,
          compactionThreshold: compactionOptions.budget.compactionThreshold,
          ...(compactionOptions.maxOutputBytes === undefined ? {} : { maxOutputBytes: compactionOptions.maxOutputBytes }),
          ...(compactionOptions.mode === undefined ? {} : { mode: compactionOptions.mode }),
        });
  const compaction: AgentCompactionHandle | undefined = compactionOptions === undefined
    ? undefined
    : (() => {
        const surface = compactionOptions.surface ?? createSessionSurface();
        const workspaceStore = compactionOptions.workspaceStore ?? (
          compactionOptions.workspaceStorePath === undefined
            ? createMemoryWorkspaceStore()
            : createFileWorkspaceStore({ root: compactionOptions.workspaceStorePath })
        );
        const offloader = compactionOptions.offloader ?? createOffloader(
          workspaceStore,
          compactionOptions.maxOutputBytes === undefined ? {} : { maxOutputBytes: compactionOptions.maxOutputBytes }
        );
        for (const message of ctx.restoredTranscript.messages) surface.append(message);
        return { surface, offloader, budgetTracker: createBudgetTracker(compactionBudget!) };
      })();
  ctx.compactionBudget = compactionBudget;
  ctx.compaction = compaction;
  ctx.persistCompaction = async (lineages: readonly import('@zeta-agent/agent-framework').CompactionLineage[]): Promise<void> => {
    const store = ctx.activeSessionStore;
    if (store === undefined) return;
    for (const lineage of lineages.slice(ctx.persistedLineageCount)) {
      await store.appendRecap(lineage.recap, lineage.uris, {
        threshold: lineage.threshold,
        preTokenCount: lineage.preTokenCount,
      });
    }
    ctx.persistedLineageCount = lineages.length;
  };
  ctx.emitCompaction = async (event: import('@zeta-agent/agent-framework').CompactionEvent): Promise<void> => {
    if (compactionOptions?.emit !== undefined) await compactionOptions.emit(event);
    if (ctx.auditSink === undefined) return;
    ctx.recordAudit(
      "compaction",
      stableHash(JSON.stringify({ threshold: "threshold" in event ? event.threshold : 0, preTokenCount: event.preTokenCount })),
      event.type,
      stableHash(JSON.stringify(event)),
      `compaction:${event.preTokenCount}`
    );
  };
  if (compaction !== undefined) {
    ctx.stream.subscribe((event) => {
      if (event.type === "message_end") compaction.surface.append(event.message);
    });
  }
}
