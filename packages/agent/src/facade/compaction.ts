import {
  classifyRecap,
  createBudgetTracker,
  createCompactionListener,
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

/** 压缩装配复用 SessionStore 的 appendRecap 血缘与 agent_end 屏障，不另建会话协议。 */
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
        // surface 是唯一投影视图：从 committed transcript 恢复的条目必须同样在 surface 中，
        // 否则下一轮 prepareRequest 的投影会丢掉恢复出来的历史。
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
    // 已完成消息进入 surface；system 提示词只进请求，由 recap.objective 逐字承接。
    ctx.stream.subscribe((event) => {
      if (event.type === "message_end") compaction.surface.append(event.message);
    });
  }
}
