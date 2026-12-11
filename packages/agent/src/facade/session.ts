import { aggregateUsage, createInitialState } from "@zeta-agent/agent-framework";
import { executableToolNames } from "../assembly/profile";
import type { SessionStore } from "../session/store";
import { replayCommittedTranscript } from "./transcript";
import type { AgentContext } from "./context";

export function setupSession(ctx: AgentContext): void {
  function toolNamesSnapshot(): readonly string[] {
    const names = new Set<string>();
    for (const item of ctx.contributions) {
      if (item.kind === "tool") names.add(item.tool.name);
    }
    for (const name of ctx.pluginTools.keys()) names.add(name);
    for (const name of ctx.declaredLoadout.keys()) names.add(name);
    return [...names];
  }
  function activeToolNamesSnapshot(): readonly string[] {
    const pluginNames = new Set([...ctx.pluginTools.keys(), ...ctx.declaredLoadout.keys()]);
    const builtins = ctx.toolDefinitions.map((tool) => tool.name).filter((name) => !pluginNames.has(name));
    return [...executableToolNames(builtins, ctx.capabilityDiagnostics), ...pluginNames];
  }
  ctx.toolNamesSnapshot = toolNamesSnapshot;
  ctx.activeToolNamesSnapshot = activeToolNamesSnapshot;
  ctx.declaredToolNames = ctx.restoredTranscript.declaredTools ?? [...toolNamesSnapshot()];
  ctx.rebindSessionStore = (store: SessionStore): void => {
    if (ctx.activeRun !== undefined) throw new Error("ACTIVE_RUN: 会话切换必须等待当前 run 结束");
    const projection = store.projection();
    const replayed = replayCommittedTranscript(projection.messages);
    const restoredUsage = aggregateUsage(replayed.messages);
    ctx.stream.reset(createInitialState({
      messages: replayed.messages,
      systemPrompt: replayed.systemPrompt,
      ...(restoredUsage === undefined ? {} : { usage: restoredUsage }),
      ...(typeof restoredUsage?.durationMs === "number" ? { durationMs: restoredUsage.durationMs } : {}),
      ...(typeof restoredUsage?.responseId === "string" ? { responseId: restoredUsage.responseId } : {}),
    }));
    ctx.activeSessionStore = store;
    ctx.declaredToolNames = replayed.declaredTools ?? [...toolNamesSnapshot()];
    if (ctx.compaction !== undefined) {
      ctx.compaction.surface.restore({ entries: [], lineage: [] });
      for (const message of replayed.messages) ctx.compaction.surface.append(message);
    }
    ctx.persistedLineageCount = 0;
    ctx.lastRunMessages = [];
    ctx.lastTurnHadNativeTools = false;
    ctx.inbox.clear("nextTurn");
    ctx.inbox.clear("nextStep");
    ctx.inbox.clear("followUp");
  };
}
