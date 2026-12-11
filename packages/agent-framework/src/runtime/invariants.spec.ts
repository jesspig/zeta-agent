import { describe, expect, test } from "bun:test";
import { createEventStream, createInitialState, type AgentEvent } from "./agent";
import { createInbox } from "./inbox";
import { runLoop, type AssistantResult, type LastTurn, type LoopRuntime, type ToolResult } from "./loop";
import { createDecisionWaterfall, type AgentDecision, type DecisionWaterfall } from "./decision";
import { executeConditionalBatch } from "../tools/parallel";
import { createToolPipeline, declareToolChanges, runToolCall, type BatchContext, type ToolExecuteContext } from "../tools/pipeline";
import { AgentPluginManager } from "../plugins/manager";
import {
  INVARIANT_NAMES, RUNTIME_DIR, continueTurnResponses, createProbes, declareToolChangesLegacy, deltaInput,
  legacyDependencyScan, legacyHookProbe, makeThrowingWaterfall, nestedToolRegistry,
  nextResponse, pair, pluginDependencyScan, pluginHookProbe, responseOf, reversedToolResults,
  runLegacyStreamingTool, runLegacyTerminateBatch, streamingFixture, terminationBatchFixture,
  toolCallPair, toolTurnOptions,
  type InvariantCase, type InvariantPointTable, type PluginDecisionInput, type RuntimeOptions,
} from "./invariants-runtime-helpers.spec";
import { registerStructureTests } from "./invariants-structure-tests.spec";

export const INVARIANT_TEST_POINTS: InvariantPointTable = {
  1: { point: "assistant message_end 屏障", keywords: ["message_end", "preflight", "barrier"], assertFragment: "sawMessageEndBeforeTool", pluginFragment: "sawMessageEndBeforeTool" },
  2: { point: "完成顺序 vs 源码顺序解耦", keywords: ["tool_execution_end", "callId", "reverse"], assertFragment: "reverseOrderObserved", pluginFragment: "reverseOrderObserved" },
  3: { point: "error/aborted 硬退出", keywords: ["stopReason", "error", "continue"], assertFragment: "hardExitObserved", pluginFragment: "hardExitObserved" },
  4: { point: "end 不清队列", keywords: ["prepareNextTurn", "queue", "agent_end"], assertFragment: "endKeepsQueueObserved", pluginFragment: "endKeepsQueueObserved" },
  5: { point: "continue 保证一次请求", keywords: ["streamCount", "naturalRequest", "continue"], assertFragment: "naturalRequestSeen", pluginFragment: "naturalRequestSeen" },
  6: { point: "hook no-throw", keywords: ["throw", "waterfall", "safe-fallback"], assertFragment: "errorHookInvoked", pluginFragment: "errorHookInvoked" },
  7: { point: "streamFn 不抛错", keywords: ["streamAssistant", "error", "agent_end"], assertFragment: "streamErrorObserved", pluginFragment: "streamErrorObserved" },
  8: { point: "迟到 onUpdate 丢弃 + durationMs 边界", keywords: ["onUpdate", "durationMs", "settle"], assertFragment: "lateUpdateObserved", pluginFragment: "lateUpdateObserved" },
  9: { point: "core 无持久化/provider 依赖", keywords: ["import", "runtime", "dependency"], assertFragment: "dependencyScanRan", pluginFragment: "dependencyScanRan" },
  10: { point: "terminate 全批次规则", keywords: ["terminate", "batch", "controller"], assertFragment: "mixedBatchObserved", pluginFragment: "mixedBatchObserved" },
  11: { point: "runToolCall 走 hooks 无事件", keywords: ["nested", "toolCall", "event"], assertFragment: "legacyNestedInvoked", pluginFragment: "pluginNestedInvoked" },
  12: { point: "system 消息单一事实源", keywords: ["system", "delta", "single-source"], assertFragment: "singleSourceVerified", pluginFragment: "singleSourceVerified" },
};
function makeLegacyRuntime(options: RuntimeOptions = {}) {
  const probes = createProbes();
  const response = responseOf(options);
  const runtime: LoopRuntime = {
    inbox: probes.inbox,
    emit: (event) => probes.stream.emit(event),
    getState: () => probes.stream.getState(),
    prepareRequest: (request) => {
      probes.countRequest();
      options.onRequest?.(request);
      return request;
    },
    streamAssistant: async () => nextResponse(probes, options, response),
    executeToolCalls: async () => options.toolResults ?? [],
    prepareNextTurn: () => {
      if (options.prepareNextTurnCalls) options.prepareNextTurnCalls.count += 1;
    },
    finishTurn: options.finishTurnLegacy ?? (() => ({ action: "continue" })),
    waterfall: options.waterfall,
  };
  return { ...probes, runtime };
}

function makePluginRuntime(options: RuntimeOptions = {}) {
  const probes = createProbes();
  const response = responseOf(options);
  const manager = new AgentPluginManager();
  const decisionFn = options.decisionPlugin ?? (() => ({ kind: "exit", reason: "end" }));

  manager.addHook<PluginDecisionInput>("decision", (input) => {
    const override = decisionFn(input.state, input.turn);
    return override === undefined ? input : { ...input, decision: override };
  });
  manager.addHook("prepareNextTurn", () => {
    if (options.prepareNextTurnCalls) options.prepareNextTurnCalls.count += 1;
  });

  const waterfall = createDecisionWaterfall();
  waterfall.add(async (_decision, next, context) => {
    const event = context.event;
    const turn: LastTurn = event.type === "turn_end"
      ? { message: event.message, toolResults: event.toolResults }
      : { message: { role: "assistant", content: "" }, toolResults: [] };
    const result = await manager.run<PluginDecisionInput>("decision", {
      decision: _decision,
      state: context.state,
      turn,
    });
    next(result.decision);
  });

  const runtime: LoopRuntime = {
    inbox: probes.inbox,
    emit: (event) => probes.stream.emit(event),
    getState: () => probes.stream.getState(),
    prepareRequest: (request) => {
      probes.countRequest();
      options.onRequest?.(request);
      return request;
    },
    streamAssistant: async () => nextResponse(probes, options, response),
    executeToolCalls: async () => options.toolResults ?? [],
    prepareNextTurn: () => {
      void manager.run("prepareNextTurn", probes.stream.getState());
    },
    waterfall,
  };
  return { ...probes, runtime, manager };
}

const cases: readonly InvariantCase[] = [
  pair(1, INVARIANT_NAMES[0], async () => {
    const { runtime, order, stream } = makeLegacyRuntime(toolTurnOptions());
    let sawMessageEndBeforeTool = false;
    stream.subscribe((e) => {
      if (e.type === "message_end" && !sawMessageEndBeforeTool) {
        sawMessageEndBeforeTool = order.filter((x) => x === "tool_execution_start").length === 0;
      }
    });
    await runLoop(runtime);
    expect(sawMessageEndBeforeTool).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const { runtime, order, stream } = makePluginRuntime(toolTurnOptions());
    let sawMessageEndBeforeTool = false;
    stream.subscribe((e) => {
      if (e.type === "message_end" && !sawMessageEndBeforeTool) {
        sawMessageEndBeforeTool = order.filter((x) => x === "tool_execution_start").length === 0;
      }
    });
    await runLoop(runtime);
    expect(sawMessageEndBeforeTool).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(2, INVARIANT_NAMES[1], async () => {
    const calls = toolCallPair();
    const results: ToolResult[] = reversedToolResults();
    const { runtime, startCallIds, endCallIds } = makeLegacyRuntime({
      response: { toolCalls: calls, stopReason: "stop" },
      toolResults: results,
      finishTurnLegacy: () => ({ action: "end" as const }),
    });
    await runLoop(runtime);
    expect(startCallIds).toEqual(["c1", "c2"]);
    expect(endCallIds).toEqual(["c2", "c1"]);
    const reverseOrderObserved =
      startCallIds.join(",") === "c1,c2" && endCallIds.join(",") === "c2,c1";
    expect(reverseOrderObserved).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const calls = toolCallPair();
    const results: ToolResult[] = reversedToolResults();
    const { runtime, startCallIds, endCallIds } = makePluginRuntime({
      response: { toolCalls: calls, stopReason: "stop" },
      toolResults: results,
    });
    await runLoop(runtime);
    expect(startCallIds).toEqual(["c1", "c2"]);
    expect(endCallIds).toEqual(["c2", "c1"]);
    const reverseOrderObserved =
      startCallIds.join(",") === "c1,c2" && endCallIds.join(",") === "c2,c1";
    expect(reverseOrderObserved).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(3, INVARIANT_NAMES[2], async () => {
    const { runtime, getStreamCount } = makeLegacyRuntime({
      response: { stopReason: "error", toolCalls: [] },
      finishTurnLegacy: () => ({ action: "continue" }),
    });
    await runLoop(runtime);
    const hardExitObserved = getStreamCount() === 1;
    expect(getStreamCount()).toBe(1);
    expect(hardExitObserved).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const { runtime, getStreamCount } = makePluginRuntime({
      response: { stopReason: "error", toolCalls: [] },
      decisionPlugin: () => ({ kind: "reasoning", note: "retry" }) as const,
    });
    await runLoop(runtime);
    const hardExitObserved = getStreamCount() === 1;
    expect(getStreamCount()).toBe(1);
    expect(hardExitObserved).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(4, INVARIANT_NAMES[3], async () => {
    const prepare = { count: 0 };
    const { runtime, inbox, order: runtimeOrder } = makeLegacyRuntime({
      prepareNextTurnCalls: prepare,
      finishTurnLegacy: () => ({ action: "end" }),
    });
    inbox.inject({ role: "user", content: "queued" });
    await runLoop(runtime);
    const endKeepsQueueObserved =
      prepare.count === 0 && runtimeOrder.filter((e) => e === "agent_end").length === 1;
    expect(prepare.count).toBe(0);
    expect(inbox.size("nextStep")).toBe(1);
    expect(runtimeOrder.filter((e) => e === "agent_end")).toHaveLength(1);
    expect(endKeepsQueueObserved).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const prepare = { count: 0 };
    const { runtime, inbox, order: runtimeOrder } = makePluginRuntime({
      prepareNextTurnCalls: prepare,
      decisionPlugin: () => ({ kind: "exit", reason: "end" }) as const,
    });
    inbox.inject({ role: "user", content: "queued" });
    await runLoop(runtime);
    const endKeepsQueueObserved =
      prepare.count === 0 && runtimeOrder.filter((e) => e === "agent_end").length === 1;
    expect(prepare.count).toBe(0);
    expect(inbox.size("nextStep")).toBe(1);
    expect(runtimeOrder.filter((e) => e === "agent_end")).toHaveLength(1);
    expect(endKeepsQueueObserved).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(5, INVARIANT_NAMES[4], async () => {
    let finishCount = 0;
    const { runtime, getStreamCount } = makeLegacyRuntime({
      responses: continueTurnResponses(),
      toolResults: [{ callId: "c1", message: { role: "toolResult", content: "r" } }],
      finishTurnLegacy: () => {
        finishCount += 1;
        return finishCount === 1 ? ({ action: "continue" } as const) : undefined;
      },
    });
    await runLoop(runtime);
    const naturalRequestSeen = finishCount >= 1 && getStreamCount() === 2;
    expect(getStreamCount()).toBe(2);
    expect(naturalRequestSeen).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    let finishCount = 0;
    const { runtime, getStreamCount } = makePluginRuntime({
      responses: continueTurnResponses(),
      toolResults: [{ callId: "c1", message: { role: "toolResult", content: "r" } }],
      decisionPlugin: () => {
        finishCount += 1;
        return finishCount === 1 ? ({ kind: "reasoning", note: "more" } as const) : ({ kind: "exit", reason: "done" } as const);
      },
    });
    await runLoop(runtime);
    const naturalRequestSeen = finishCount >= 1 && getStreamCount() === 2;
    expect(getStreamCount()).toBe(2);
    expect(naturalRequestSeen).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(6, INVARIANT_NAMES[5], async () => {
    let errorHookInvoked = false;
    const errorWaterfall = makeThrowingWaterfall(() => {
      errorHookInvoked = true;
      throw new Error("legacy hook throw");
    });
    const { runtime, order } = makeLegacyRuntime({
      finishTurnLegacy: () => undefined,
      waterfall: errorWaterfall,
    });
    let runThrew = false;
    let safeFallback = false;
    try {
      await runLoop(runtime);
      safeFallback = order.includes("agent_end");
    } catch {
      runThrew = true;
    }
    expect(errorHookInvoked).toBe(true);
    expect(runThrew).toBe(false);
    expect(safeFallback).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    let errorHookInvoked = false;
    const { runtime, order, manager } = makePluginRuntime({
      decisionPlugin: () => {
        errorHookInvoked = true;
        throw new Error("plugin hook throw");
      },
    });
    let runThrew = false;
    let safeFallback = false;
    try {
      await runLoop(runtime);
      safeFallback = order.includes("agent_end");
    } catch {
      runThrew = true;
    }
    expect(errorHookInvoked).toBe(true);
    expect(manager.chain("decision").size).toBeGreaterThan(0);
    expect(runThrew).toBe(false);
    expect(safeFallback).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(7, INVARIANT_NAMES[6], async () => {
    const { runtime, order } = makeLegacyRuntime({
      response: { stopReason: "error", toolCalls: [] },
    });
    await expect(runLoop(runtime)).resolves.toBeDefined();
    const streamErrorObserved = order.includes("agent_end");
    expect(order).toContain("agent_end");
    expect(streamErrorObserved).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const { runtime, order } = makePluginRuntime({
      response: { stopReason: "error", toolCalls: [] },
    });
    await expect(runLoop(runtime)).resolves.toBeDefined();
    const streamErrorObserved = order.includes("agent_end");
    expect(order).toContain("agent_end");
    expect(streamErrorObserved).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(8, INVARIANT_NAMES[7], async () => {
    const updates: unknown[] = [];
    const fixture = streamingFixture();
    const onUpdate = (partialResult: unknown): void => { updates.push(partialResult); };
    const legacy = runLegacyStreamingTool(fixture.tool, { clock: fixture.clock, onUpdate });
    expect(legacy.updates).toEqual(["early"]);
    legacy.emitLate();
    const lateUpdateObserved = updates.length === 1 && updates[0] === "early";
    expect(updates).toEqual(["early"]);
    expect(legacy.durationMs).toBe(5);
    expect(lateUpdateObserved).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const updates: unknown[] = [];
    let captured: ToolExecuteContext | undefined;
    const fixture = streamingFixture((exec) => { captured = exec; });
    const toolPipeline = createToolPipeline({
      registry: fixture.registry,
      clock: fixture.clock,
      onUpdate: (update) => { updates.push(update.partialResult); },
    });
    const result = await toolPipeline.executeCall({ id: "s", tool: "streaming", input: {} });
    expect(updates).toEqual(["early"]);
    captured?.onUpdate("late");
    const lateUpdateObserved = updates.length === 1 && updates[0] === "early";
    expect(updates).toEqual(["early"]);
    expect(result.durationMs).toBe(5);
    expect(lateUpdateObserved).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(9, INVARIANT_NAMES[8], async () => {
    const runtimeDir = RUNTIME_DIR;
    const { scanned: dependencyScanRan, offenders } = legacyDependencyScan(runtimeDir);
    expect(dependencyScanRan).toBe(true);
    expect(offenders).toEqual([]);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const runtimeDir = RUNTIME_DIR;
    const { scanned: dependencyScanRan, offenders } = await pluginDependencyScan(runtimeDir);
    expect(dependencyScanRan).toBe(true);
    expect(offenders).toEqual([]);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(10, INVARIANT_NAMES[9], async () => {
    const { registry, controller, batch } = terminationBatchFixture();
    const results = await runLegacyTerminateBatch(batch, registry, controller);
    const mixedBatchObserved =
      results.length === 2 && results[1]?.isError === false && controller.terminated === false;
    expect(results).toHaveLength(2);
    expect(results[1]?.isError).toBe(false);
    expect(controller.terminated).toBe(false);
    expect(mixedBatchObserved).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const { registry, controller, batch } = terminationBatchFixture();
    const results = await executeConditionalBatch(batch, { registry, controller });
    const mixedBatchObserved =
      results.length === 2 && results[1]?.isError === false && controller.terminated === false;
    expect(results).toHaveLength(2);
    expect(results[1]?.isError).toBe(false);
    expect(controller.terminated).toBe(false);
    expect(mixedBatchObserved).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(11, INVARIANT_NAMES[10], async () => {
    let legacyNestedInvoked = false;
    const registry = nestedToolRegistry(() => { legacyNestedInvoked = true; });
    const ctx: BatchContext = { registry };
    const { runtime, order, stream } = makeLegacyRuntime({
      response: { toolCalls: [{ id: "c1", name: "nested-tool", args: {} }], stopReason: "stop" },
      toolResults: [{ callId: "c1", message: { role: "toolResult", content: "r" } }],
      finishTurnLegacy: () => ({ action: "end" }),
    });
    await runLoop(runtime);
    const afterRunEvents = order.length;
    const afterRunMessages = stream.getState().messages.length;
    const nested = await runToolCall({ id: "c1", name: "nested-tool", args: {} }, ctx);
    expect(nested.callId).toBe("c1");
    expect(nested.isError).toBe(false);
    expect("message" in nested).toBe(false);
    expect(legacyNestedInvoked).toBe(true);
    expect(order.length).toBe(afterRunEvents);
    expect(stream.getState().messages.length).toBe(afterRunMessages);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    let pluginNestedInvoked = false;
    const registry = nestedToolRegistry(() => { pluginNestedInvoked = true; });
    const { runtime, order, stream, manager } = makePluginRuntime({
      response: { toolCalls: [{ id: "c1", name: "nested-tool", args: {} }], stopReason: "stop" },
      toolResults: [{ callId: "c1", message: { role: "toolResult", content: "r" } }],
    });
    const ctx: BatchContext = { registry, manager };
    await runLoop(runtime);
    const afterRunEvents = order.length;
    const afterRunMessages = stream.getState().messages.length;
    const nested = await runToolCall({ id: "c1", name: "nested-tool", args: {} }, ctx);
    expect(nested.callId).toBe("c1");
    expect(nested.isError).toBe(false);
    expect("message" in nested).toBe(false);
    expect(pluginNestedInvoked).toBe(true);
    expect(order.length).toBe(afterRunEvents);
    expect(stream.getState().messages.length).toBe(afterRunMessages);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),

  pair(12, INVARIANT_NAMES[11], async () => {
    const { systemPrompt, previous, next } = deltaInput();
    const delta = declareToolChangesLegacy(previous, next, systemPrompt);
    expect(delta.toolsAdded).toEqual(["write"]);
    expect(delta.toolsRemoved).toEqual([]);
    expect(delta.messages).toHaveLength(1);
    const systemMessage = delta.messages[0];
    expect(systemMessage?.role).toBe("system");
    expect(String(systemMessage?.content)).toBe("sys\ntools: read, write");
    const startedFromSingleSource = createInitialState({ systemPrompt }).messages.length === 0;
    const deltaAligned = delta.messages.length === 1 &&
      String(systemMessage?.content).includes(`tools: ${next.join(", ")}`);
    const singleSourceVerified = startedFromSingleSource && deltaAligned && delta.toolsAdded.length === 1;
    expect(startedFromSingleSource).toBe(true);
    expect(deltaAligned).toBe(true);
    expect(singleSourceVerified).toBe(true);
    expect(await legacyHookProbe(makeLegacyRuntime)).toBe(true);
  }, async () => {
    const { systemPrompt, previous, next } = deltaInput();
    const delta = declareToolChanges(previous, next, systemPrompt);
    expect(delta.toolsAdded).toEqual(["write"]);
    expect(delta.toolsRemoved).toEqual([]);
    expect(delta.messages).toHaveLength(1);
    expect(delta.messages[0]?.role).toBe("system");
    expect(String(delta.messages[0]?.content)).toBe("sys\ntools: read, write");
    const startedFromSingleSource = createInitialState({ systemPrompt }).messages.length === 0;
    const deltaAligned = delta.messages.length === 1 &&
      String(delta.messages[0]?.content).includes("tools: read, write");
    const singleSourceVerified = startedFromSingleSource && deltaAligned && delta.toolsAdded.length === 1;
    expect(startedFromSingleSource).toBe(true);
    expect(deltaAligned).toBe(true);
    expect(singleSourceVerified).toBe(true);
    expect(await pluginHookProbe(makePluginRuntime)).toBe(true);
  }),
];

registerStructureTests({ cases, makeLegacyRuntime, makePluginRuntime });

for (const item of cases) {
  describe(`inv-core-${item.id}-${item.name}`, () => {
    test("legacy", async () => {
      await item.legacy();
    });
    test("plugin", async () => {
      await item.plugin();
    });
  });
}
