import { aggregateUsage, createInitialState } from "@zeta-agent/agent-framework";
import { executableToolNames } from "../assembly/profile";
import type { SessionStore } from "../session/store";
import { replayCommittedTranscript } from "./transcript";
import type { AgentContext } from "./context";

/** 工具名快照与会话重绑定：只替换 transcript 基线与写入目标，不重建 Agent/插件/provider 注册。 */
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
  /** 最终 active registry：能力不支持的 builtin 被排除，显式注入的插件工具默认可执行。 */
  function activeToolNamesSnapshot(): readonly string[] {
    // 显式注入的插件工具默认可执行；builtin 只认由 ctx.capabilityReports 折叠出的诊断。
    const pluginNames = new Set([...ctx.pluginTools.keys(), ...ctx.declaredLoadout.keys()]);
    const builtins = ctx.toolDefinitions.map((tool) => tool.name).filter((name) => !pluginNames.has(name));
    return [...executableToolNames(builtins, ctx.capabilityDiagnostics), ...pluginNames];
  }
  ctx.toolNamesSnapshot = toolNamesSnapshot;
  ctx.activeToolNamesSnapshot = activeToolNamesSnapshot;
  /** 上一次声明的工具名优先取 committed transcript；没有声明时以真实 registry 为基线。 */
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
    // surface 随会话一起重建：旧投影/血缘不能污染新会话的下一轮请求。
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
