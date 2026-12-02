import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "bun:test";
import { createEventStream, type AgentEvent, type AgentState } from "./agent";
import { createInbox } from "./inbox";
import { runLoop, type AssistantResult, type LastTurn, type LoopRuntime, type ToolResult } from "./loop";
import { createDecisionWaterfall, type AgentDecision, type DecisionWaterfall } from "./decision";
import { executeConditionalBatch, type ConditionalCall } from "../tools/parallel";
import { createTerminationController, createToolRegistry, type BatchContext, type ToolDescriptor, type ToolExecuteContext } from "../tools/pipeline";
import { AgentPluginManager } from "../plugins/manager";

interface InvariantCase {
  readonly id: number;
  readonly name: string;
  /** 两版独立的断言体：各自构造接线、各自设哨兵、各自内联全部行为断言。 */
  readonly legacy: () => void | Promise<void>;
  readonly plugin: () => void | Promise<void>;
}

/** 运行时构造选项：覆盖各不变量所需的钩子与响应。 */
interface RuntimeOptions {
  readonly response?: Partial<AssistantResult>;
  /** 按轮次覆盖响应：索引 i 对应第 i+1 次 streamAssistant，缺省沿用 response。 */
  readonly responses?: readonly Partial<AssistantResult>[];
  readonly toolResults?: readonly ToolResult[];
  readonly finishTurnLegacy?: (turn: LastTurn) => { action: "continue" | "end" } | undefined;
  readonly decisionPlugin?: (state: AgentState, turn: LastTurn) => AgentDecision;
  readonly prepareNextTurnCalls?: { count: number };
  readonly onRequest?: (request: unknown) => void;
  /** #6 专用：legacy 版字段赋值一个抛错 hook 的 waterfall。 */
  readonly waterfall?: DecisionWaterfall;
}

/** 决策链在插件管理器中流转的输入。 */
interface PluginDecisionInput {
  readonly decision: AgentDecision;
  readonly state: AgentState;
  readonly turn: LastTurn;
}

/** 只负责观察（事件序列 / 工具 id / 计数），与行为断言体无关，两版共用不构成共享断言。 */
function createProbes() {
  const stream = createEventStream();
  const order: string[] = [];
  const startCallIds: string[] = [];
  const endCallIds: string[] = [];
  stream.subscribe((event: AgentEvent) => {
    order.push(event.type);
    if (event.type === "tool_execution_start") startCallIds.push(event.toolCallId);
    if (event.type === "tool_execution_end") endCallIds.push(event.toolCallId);
  });
  const inbox = createInbox();
  let requestCount = 0;
  let streamCount = 0;
  return {
    stream,
    inbox,
    order,
    startCallIds,
    endCallIds,
    getRequestCount: () => requestCount,
    getStreamCount: () => streamCount,
    countRequest: () => { requestCount += 1; },
    nextStream: () => { requestCount += 1; streamCount += 1; return streamCount; },
  };
}

function responseOf(options: RuntimeOptions): AssistantResult {
  return {
    message: { role: "assistant", content: "ok" },
    toolCalls: [],
    stopReason: "stop",
    ...options.response,
  };
}

function nextResponse(
  probes: ReturnType<typeof createProbes>,
  options: RuntimeOptions,
  response: AssistantResult
): AssistantResult {
  const n = probes.nextStream();
  // 安全阀：continue 场景在若干轮后强制硬退出，避免断言用例无限循环。
  if (n > 3) return { ...response, stopReason: "error", toolCalls: [] };
  const override = options.responses?.[n - 1];
  return override === undefined ? response : { ...response, ...override };
}

/** legacy 版：hook 通过字段赋值驱动（finishTurn / waterfall 字段）。 */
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

/**
 * plugin 版：hook 由真 AgentPluginManager 驱动。
 * manager 的 decision 链负责产出决策，DecisionWaterfall 仅作桥接；不使用 decision 字段赋值。
 */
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

function pair(
  id: number,
  name: string,
  legacy: () => void | Promise<void>,
  plugin: () => void | Promise<void>
): InvariantCase {
  return { id, name, legacy, plugin };
}

/**
 * #8/#9/#10/#12 是工具/静态性质，不构造 runLoop runtime。旧版两版仅哨兵不同、属复制逻辑；
 * 这里为每条引入真实双适配器：legacy 走本地旧路径实现，plugin 走框架实现（pipeline / parallel /
 * declareToolChanges / 插件管理器 hook 链）。两版各自断言，不再只靠末尾哨兵区分。
 */

/** #8 legacy：本地直接调用工具，settle 边界由自身维护，不经过框架流水线。 */
function runLegacyStreamingTool(
  tool: ToolDescriptor,
  options: {
    readonly clock: () => number;
    readonly onUpdate: (partialResult: unknown) => void;
  }
): { readonly updates: readonly unknown[]; readonly durationMs: number; readonly emitLate: () => void } {
  const updates: unknown[] = [];
  let settled = false;
  let captured: ToolExecuteContext | undefined;
  const exec: ToolExecuteContext = {
    onUpdate(partialResult) {
      if (settled) return;
      updates.push(partialResult);
      options.onUpdate(partialResult);
    },
    terminate: () => {},
    terminated: () => false,
  };
  captured = exec;
  const startedAt = options.clock();
  void tool.execute({}, exec);
  const endedAt = options.clock();
  settled = true;
  return {
    updates,
    durationMs: Math.max(0, endedAt - startedAt),
    emitLate: () => { captured?.onUpdate("late"); },
  };
}

/** #9 legacy：直接扫描 runtime 源码的 import 声明。 */
function legacyDependencyScan(runtimeDir: string): { readonly scanned: boolean; readonly offenders: string[] } {
  const files = readdirSync(runtimeDir).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".spec.ts"));
  const forbidden = /(?:@zeta-agent\/)?(?:deploy|session-persistence|persistence|provider(?:s)?)(?:\/|["']|$)/;
  const offenders: string[] = [];
  let scanned = false;
  for (const name of files) {
    const source = readFileSync(join(runtimeDir, name), "utf8");
    for (const line of source.split(/\r?\n/)) {
      scanned = true;
      const match = /^\s*(?:import|export)\s+(?!type\b).*?from\s*["']([^"']+)["']/.exec(line);
      const bare = /^\s*import\s*["']([^"']+)["']/.exec(line);
      const spec = match?.[1] ?? bare?.[1];
      if (spec !== undefined && forbidden.test(spec)) offenders.push(`${name}: ${spec}`);
    }
  }
  return { scanned, offenders };
}

/** #9 plugin：同一 dependency 性质经插件管理器 hook 链驱动，独立实现 import 提取。 */
async function pluginDependencyScan(runtimeDir: string): Promise<{ readonly scanned: boolean; readonly offenders: string[] }> {
  type ScanInput = { readonly runtimeDir: string; scanned: boolean; offenders: string[] };
  const manager = new AgentPluginManager();
  manager.addHook<ScanInput>("dependencyScan", (input) => {
    const files = readdirSync(input.runtimeDir).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".spec.ts"));
    const forbidden = /(?:@zeta-agent\/)?(?:deploy|session-persistence|persistence|provider(?:s)?)(?:\/|["']|$)/;
    const offenders: string[] = [];
    let scanned = false;
    for (const name of files) {
      const source = readFileSync(join(input.runtimeDir, name), "utf8");
      for (const line of source.split(/\r?\n/)) {
        scanned = true;
        const quoted = /["']([^"']+)["']/.exec(line)?.[1];
        if (
          quoted !== undefined &&
          /^\s*(?:import|export)\b/.test(line) &&
          !/^\s*import\s+type\b/.test(line) &&
          forbidden.test(quoted)
        ) {
          offenders.push(`${name}: ${quoted}`);
        }
      }
    }
    return { ...input, scanned, offenders };
  });
  const result = await manager.run<ScanInput>("dependencyScan", { runtimeDir, scanned: false, offenders: [] });
  return { scanned: result.scanned, offenders: result.offenders };
}

/** #10 legacy：本地批处理适配器，仅整批全部 terminate 才让 controller 停机。 */
async function runLegacyTerminateBatch(
  batch: readonly ConditionalCall[],
  registry: ReturnType<typeof createToolRegistry>,
  controller: ReturnType<typeof createTerminationController>
): Promise<readonly { readonly callId: string; readonly isError: boolean; readonly durationMs: number }[]> {
  const results: Array<{ callId: string; isError: boolean; durationMs: number }> = [];
  const terminates: boolean[] = [];
  for (const call of batch) {
    const tool = registry.getTool(call.tool);
    if (controller.terminated || tool === undefined) {
      results.push({ callId: call.id, isError: true, durationMs: 0 });
      terminates.push(false);
      continue;
    }
    let localTerminate = false;
    const exec: ToolExecuteContext = {
      onUpdate: () => {},
      terminate: () => { localTerminate = true; },
      terminated: () => controller.terminated,
    };
    const output = await tool.execute(call.input, exec);
    results.push({ callId: call.id, isError: output === undefined || output === null, durationMs: 0 });
    terminates.push(localTerminate);
  }
  if (terminates.length === batch.length && terminates.every(Boolean)) controller.terminate("all-terminated");
  return results;
}

/** #12 legacy：本地工具声明 delta 构造器，不调用框架 declareToolChanges。 */
function declareToolChangesLegacy(
  previous: readonly string[],
  next: readonly string[],
  systemPrompt = ""
): {
  readonly toolsAdded: string[];
  readonly toolsRemoved: string[];
  readonly messages: readonly { readonly role: "system"; readonly content: string }[];
} {
  const before = new Set(previous);
  const after = new Set(next);
  const toolsAdded = [...after].filter((name) => !before.has(name));
  const toolsRemoved = [...before].filter((name) => !after.has(name));
  const content = [systemPrompt, `tools: ${[...after].sort().join(", ")}`].filter((line) => line.length > 0).join("\n");
  const messages = toolsAdded.length > 0 || toolsRemoved.length > 0 || systemPrompt.length > 0
    ? [{ role: "system" as const, content }]
    : [];
  return { toolsAdded, toolsRemoved, messages };
}

const INVARIANT_NAMES = [
  "message-end-barrier", // #1
  "completion-order-decoupled", // #2
  "error-aborted-hard-exit", // #3
  "end-keeps-queue", // #4
  "continue-one-request", // #5
  "hook-no-throw", // #6
  "streamfn-no-throw", // #7
  "late-update-dropped", // #8
  "core-no-persistence-provider", // #9
  "terminate-all-batch", // #10
  "runtoolcall-hooks-no-event", // #11
  "system-single-source", // #12
] as const;

export async function legacyHookProbe(factory: LegacyFactory): Promise<boolean> {
  let invoked = false;
  const { runtime } = factory({
    finishTurnLegacy: (turn) => {
      invoked = turn.message.role === "assistant";
      return { action: "end" };
    },
  });
  await runLoop(runtime);
  return invoked;
}

export async function pluginHookProbe(factory: PluginFactory): Promise<boolean> {
  let invoked = false;
  const { runtime, manager } = factory({
    decisionPlugin: () => {
      invoked = true;
      return { kind: "exit", reason: "dual-version-probe" };
    },
  });
  await runLoop(runtime);
  // 哨兵强化：decision 钩子确实注册并运行在插件管理器的链上，而非字段赋值。
  expect(manager.chain("decision").size).toBeGreaterThan(0);
  return invoked;
}


export const RUNTIME_DIR = dirname(fileURLToPath(import.meta.url));

export type { InvariantCase, PluginDecisionInput, RuntimeOptions };

export type InvariantPointTable = Record<number, { readonly point: string; readonly keywords: readonly string[]; readonly assertFragment: string; readonly pluginFragment: string }>;
export type LegacyFactory = (options?: RuntimeOptions) => { readonly order: string[]; readonly runtime: LoopRuntime };
export type PluginFactory = (options?: RuntimeOptions) => { readonly order: string[]; readonly runtime: LoopRuntime; readonly manager: AgentPluginManager };

export function toolTurnOptions(): RuntimeOptions {
  return {
    response: { toolCalls: [{ id: "c1", name: "tool", args: {} }], stopReason: "stop" },
    toolResults: [{ callId: "c1", message: { role: "toolResult", content: "r" } }],
  };
}

export function toolCallPair() {
  return [
    { id: "c1", name: "tool", args: {} },
    { id: "c2", name: "tool", args: {} },
  ];
}

export function reversedToolResults(): ToolResult[] {
  return [
    { callId: "c2", message: { role: "toolResult", content: "second" } },
    { callId: "c1", message: { role: "toolResult", content: "first" } },
  ];
}

export function continueTurnResponses(): Partial<AssistantResult>[] {
  return [
    { toolCalls: [{ id: "c1", name: "tool", args: {} }], stopReason: "stop" },
    { toolCalls: [], stopReason: "stop" },
  ];
}

export function makeThrowingWaterfall(onThrow: () => void): DecisionWaterfall {
  const waterfall = createDecisionWaterfall();
  waterfall.add(onThrow);
  return waterfall;
}

export function streamingFixture(capture?: (exec: ToolExecuteContext) => void) {
  let now = 0;
  const registry = createToolRegistry();
  const tool: ToolDescriptor = {
    name: "streaming",
    inputSchema: [],
    outputSchema: ["ok"],
    execute: (_input, exec) => {
      capture?.(exec);
      exec.onUpdate("early");
      now += 5;
      return { ok: true };
    },
  };
  registry.registerTool(tool);
  return { registry, tool, clock: () => now };
}

export function terminationBatchFixture() {
  const registry = createToolRegistry();
  const descriptor = (name: string, exec: ToolDescriptor["execute"]): ToolDescriptor => ({
    name,
    inputSchema: [],
    outputSchema: ["ok"],
    execute: exec,
  });
  registry.registerTool(descriptor("a", (_input, exec) => {
    exec.terminate();
    return { ok: true };
  }));
  registry.registerTool(descriptor("b", () => ({ ok: true })));
  const controller = createTerminationController();
  const batch: readonly ConditionalCall[] = [
    { id: "a", tool: "a", input: {} },
    { id: "b", tool: "b", input: {}, dependsOn: ["a"] },
  ];
  return { registry, controller, batch };
}

export function nestedToolRegistry(onInvoke: () => void) {
  const registry = createToolRegistry();
  registry.registerTool({
    name: "nested-tool",
    inputSchema: [],
    outputSchema: ["ok"],
    execute: () => {
      onInvoke();
      return { ok: true };
    },
  });
  return registry;
}

export function deltaInput() {
  return { systemPrompt: "sys", previous: ["read"], next: ["read", "write"] };
}

export { createProbes, pair, responseOf, nextResponse, legacyDependencyScan, pluginDependencyScan, runLegacyStreamingTool, runLegacyTerminateBatch, declareToolChangesLegacy, INVARIANT_NAMES };
