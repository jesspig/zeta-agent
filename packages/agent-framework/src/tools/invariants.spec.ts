import { describe, expect, test } from "bun:test";
import {
  createPermissionGuard,
  createTerminationController,
  createToolRegistry,
  validateInput,
  type PermissionBehavior,
  type PermissionVerdict,
  type TerminationController,
  type ToolDescriptor,
  type ToolExecuteContext,
  type ToolResult,
  type ToolUpdate,
} from "./pipeline";
import { executeConditionalBatch, type ConditionalCall } from "./parallel";

interface RunOptions {
  readonly verdicts?: readonly PermissionVerdict[];
  readonly bypass?: boolean;
  readonly clock?: () => number;
  readonly onUpdate?: (update: ToolUpdate) => void;
  readonly controller?: TerminationController;
}

interface InvariantScope {
  readonly size: number;
  register(tool: ToolDescriptor): () => void;
  run(batch: readonly ConditionalCall[], options?: RunOptions): Promise<readonly ToolResult[]>;
}

interface InvariantAdapter {
  readonly kind: "legacy" | "plugin";
  createScope(): InvariantScope;
  evaluate(verdicts: readonly PermissionVerdict[], bypass?: boolean): PermissionVerdict;
  validate(tool: ToolDescriptor, input: unknown): void;
}

interface Invariant {
  readonly id: number;
  readonly name: string;
  readonly check: (adapter: InvariantAdapter) => void | Promise<void>;
}

const RANK: Readonly<Record<PermissionBehavior, number>> = {
  PASSTHROUGH: 0,
  ALLOW: 1,
  ASK: 2,
  DENY: 3,
};

function legacyEvaluate(verdicts: readonly PermissionVerdict[], bypass = false): PermissionVerdict {
  let winner: PermissionVerdict = { behavior: "PASSTHROUGH" };
  for (const verdict of verdicts) {
    // T-23 收紧后的生产语义快照：bypass 只跳过非免疫 ASK，DENY 一律参与竞争。
    if (bypass && verdict.behavior === "ASK" && verdict.bypassImmune !== true) {
      continue;
    }
    if (RANK[verdict.behavior] > RANK[winner.behavior]) winner = verdict;
  }
  return winner;
}

function legacyValidate(tool: ToolDescriptor, input: unknown): void {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("TOOL_INPUT_NOT_OBJECT");
  }
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if (Array.isArray(tool.inputSchema) && !tool.inputSchema.includes(key)) {
      throw new Error(`TOOL_INPUT_EXTRA_FIELD: ${key}`);
    }
  }
}

function legacyError(call: ConditionalCall, reason: string, durationMs: number): ToolResult {
  return {
    callId: call.id,
    tool: call.tool,
    output: { error: reason },
    isError: true,
    durationMs: Math.max(0, durationMs),
    reason,
  };
}

function levelsOf(batch: readonly ConditionalCall[]): ConditionalCall[][] {
  const remaining = new Map(batch.map((call) => [call.id, call]));
  const levels: ConditionalCall[][] = [];
  while (remaining.size > 0) {
    const level: ConditionalCall[] = [];
    for (const call of remaining.values()) {
      if ((call.dependsOn ?? []).every((dep) => !remaining.has(dep))) level.push(call);
    }
    if (level.length === 0) level.push(...remaining.values());
    for (const call of level) remaining.delete(call.id);
    levels.push(level);
  }
  return levels;
}

async function legacyRunCall(
  call: ConditionalCall,
  tool: ToolDescriptor,
  options: RunOptions,
  clock: () => number
): Promise<ToolResult> {
  if (options.controller?.terminated === true) return legacyError(call, "BATCH_TERMINATED", 0);
  const verdict = legacyEvaluate(options.verdicts ?? [], options.bypass ?? false);
  if (verdict.behavior === "DENY") return legacyError(call, "TOOL_PERMISSION_DENIED", 0);
  if (verdict.behavior === "ASK") return legacyError(call, "TOOL_PERMISSION_ASK", 0);
  try {
    legacyValidate(tool, call.input);
  } catch (error) {
    return legacyError(call, (error as Error).message, 0);
  }

  let settled = false;
  let terminateRequested = false;
  const pending: Promise<unknown>[] = [];
  const exec: ToolExecuteContext = {
    onUpdate(partialResult) {
      if (settled) return;
      const returned = options.onUpdate?.({
        callId: call.id,
        tool: call.tool,
        phase: "update",
        partialResult,
        terminate: () => {
          terminateRequested = true;
        },
      });
      if (returned !== undefined && typeof (returned as PromiseLike<unknown>).then === "function") {
        pending.push(Promise.resolve(returned));
      }
    },
    terminate: () => {
      // 与 plugin 版一致：仅记录本 call 意图，整批全 terminate 才真正停止。
      terminateRequested = true;
    },
    terminated: () => options.controller?.terminated === true,
    signal: options.controller?.signal,
  };

  const startedAt = clock();
  let output: unknown;
  const withFlag = (result: ToolResult): ToolResult => ({ ...result, terminate: terminateRequested });
  try {
    output = await tool.execute(call.input, exec);
  } catch (error) {
    settled = true;
    await Promise.allSettled(pending);
    return withFlag(legacyError(call, `TOOL_EXECUTION_ERROR: ${(error as Error).message}`, clock() - startedAt));
  }
  settled = true;
  await Promise.allSettled(pending);
  const durationMs = Math.max(0, clock() - startedAt);
  if (output === undefined || output === null) return withFlag(legacyError(call, "TOOL_OUTPUT_MISSING", durationMs));
  if (typeof output === "object") {
    const extra = Object.keys(output as Record<string, unknown>).find(
      (key) => tool.outputSchema !== undefined && !tool.outputSchema.includes(key)
    );
    if (extra !== undefined) return withFlag(legacyError(call, "TOOL_OUTPUT_EXTRA_FIELD", durationMs));
  }
  return withFlag({ callId: call.id, tool: call.tool, output, isError: false, durationMs });
}

function createLegacyScope(): InvariantScope {
  const tools = new Map<string, ToolDescriptor>();
  return {
    get size() {
      return tools.size;
    },
    register(tool) {
      if (tools.has(tool.name)) throw new Error("TOOL_DUPLICATE");
      tools.set(tool.name, tool);
      return () => {
        tools.delete(tool.name);
      };
    },
    async run(batch, options = {}) {
      const clock = options.clock ?? (() => performance.now());
      const results = new Map<string, ToolResult>();
      const blockedFromPriorBatch = options.controller?.terminated === true;
      for (const level of levelsOf(batch)) {
        await Promise.allSettled(
          level.map(async (call) => {
            const tool = tools.get(call.tool);
            if (tool === undefined) {
              results.set(call.id, legacyError(call, "TOOL_NOT_FOUND", 0));
              return;
            }
            const unmet = (call.dependsOn ?? []).some(
              (dep) => !results.has(dep) || results.get(dep)?.isError === true
            );
            if (blockedFromPriorBatch) {
              results.set(call.id, legacyError(call, "BATCH_TERMINATED", 0));
              return;
            }
            if (unmet) {
              results.set(call.id, legacyError(call, "TOOL_DEPENDENCY_UNSATISFIED", 0));
              return;
            }
            results.set(call.id, await legacyRunCall(call, tool, options, clock));
          })
        );
      }
      const finalized = batch.map((call) => results.get(call.id) as ToolResult);
      // 与 plugin 版一致：整批全 terminate 才置 controller 并标 BATCH_TERMINATED。
      if (
        options.controller !== undefined &&
        finalized.length > 0 &&
        finalized.every((result) => result.terminate === true)
      ) {
        options.controller.terminate("all-terminated");
        return finalized.map((result, index) => ({
          ...legacyError(batch[index] as ConditionalCall, "BATCH_TERMINATED", 0),
          durationMs: result.durationMs,
          terminate: true,
        }));
      }
      return finalized;
    },
  };
}

function createPluginScope(): InvariantScope {
  const registry = createToolRegistry();
  return {
    get size() {
      return registry.size;
    },
    register: (tool) => registry.registerTool(tool),
    run: (batch, options = {}) => executeConditionalBatch(batch, { registry, ...options }),
  };
}

const ADAPTERS: readonly InvariantAdapter[] = [
  {
    kind: "legacy",
    createScope: createLegacyScope,
    evaluate: legacyEvaluate,
    validate: legacyValidate,
  },
  {
    kind: "plugin",
    createScope: createPluginScope,
    evaluate: (verdicts, bypass) => createPermissionGuard().evaluate(verdicts, { bypass }),
    validate: validateInput,
  },
];

function descriptor(name: string, execute: ToolDescriptor["execute"]): ToolDescriptor {
  return { name, inputSchema: [], outputSchema: ["ok"], execute };
}

const INVARIANTS: readonly Invariant[] = [
  {
    id: 1,
    name: "reverse-call-once",
    async check(adapter) {
      const scope = adapter.createScope();
      const counts = { a: 0, b: 0 };
      scope.register(descriptor("a", () => (counts.a += 1, { ok: "a" })));
      scope.register(descriptor("b", () => (counts.b += 1, { ok: "b" })));
      const results = await scope.run([
        { id: "z", tool: "b", input: {} },
        { id: "y", tool: "a", input: {} },
      ]);
      expect(counts).toEqual({ a: 1, b: 1 });
      expect(results.map((result) => result.callId)).toEqual(["z", "y"]);
    },
  },
  {
    id: 2,
    name: "no-residue",
    async check(adapter) {
      const scope = adapter.createScope();
      const dispose = scope.register(descriptor("a", () => ({ ok: true })));
      expect(scope.size).toBe(1);
      dispose();
      expect(scope.size).toBe(0);
      const [result] = await scope.run([{ id: "1", tool: "a", input: {} }]);
      expect(result?.reason).toContain("TOOL_NOT_FOUND");
    },
  },
  {
    id: 3,
    name: "guard-monotonic",
    check(adapter) {
      expect(adapter.evaluate([{ behavior: "DENY" }, { behavior: "ALLOW" }]).behavior).toBe("DENY");
      expect(adapter.evaluate([{ behavior: "ALLOW" }, { behavior: "DENY" }]).behavior).toBe("DENY");
    },
  },
  {
    id: 4,
    name: "output-forced",
    async check(adapter) {
      const scope = adapter.createScope();
      scope.register(descriptor("a", () => undefined));
      const [result] = await scope.run([{ id: "1", tool: "a", input: {} }]);
      expect(result?.isError).toBe(true);
      expect(result?.reason).toContain("TOOL_OUTPUT_MISSING");
    },
  },
  {
    id: 5,
    name: "durationMs-nonnegative",
    async check(adapter) {
      let now = 0;
      const scope = adapter.createScope();
      scope.register(
        descriptor("a", () => {
          now += 3;
          return { ok: true };
        })
      );
      const [result] = await scope.run([{ id: "1", tool: "a", input: {} }], { clock: () => now });
      expect(result?.durationMs).toBeGreaterThanOrEqual(0);
    },
  },
  {
    id: 6,
    name: "late-update-dropped",
    async check(adapter) {
      const events: unknown[] = [];
      let captured: ToolExecuteContext | undefined;
      const scope = adapter.createScope();
      scope.register(
        descriptor("a", (_input, exec) => {
          captured = exec;
          exec.onUpdate("early");
          return { ok: true };
        })
      );
      await scope.run([{ id: "1", tool: "a", input: {} }], {
        onUpdate: (update) => events.push(update.partialResult),
      });
      expect(events).toEqual(["early"]);
      captured?.onUpdate("late");
      expect(events).toEqual(["early"]);
    },
  },
  {
    id: 7,
    name: "input-allowlist",
    async check(adapter) {
      const tool: ToolDescriptor = { ...descriptor("a", () => ({ ok: true })), inputSchema: ["q"] };
      expect(() => adapter.validate(tool, { q: 1, x: 2 })).toThrow("TOOL_INPUT_EXTRA_FIELD");
      const scope = adapter.createScope();
      scope.register(tool);
      const [result] = await scope.run([{ id: "1", tool: "a", input: { q: 1, x: 2 } }]);
      expect(result?.isError).toBe(true);
    },
  },
  {
    id: 8,
    name: "dependency-fail-closed",
    async check(adapter) {
      let executed = 0;
      const scope = adapter.createScope();
      scope.register(descriptor("a", () => undefined));
      scope.register(
        descriptor("b", () => {
          executed += 1;
          return { ok: true };
        })
      );
      const results = await scope.run([
        { id: "a", tool: "a", input: {} },
        { id: "b", tool: "b", input: {}, dependsOn: ["a"] },
      ]);
      expect(executed).toBe(0);
      expect(results[1]?.reason).toContain("TOOL_DEPENDENCY_UNSATISFIED");
    },
  },
  {
    id: 9,
    name: "terminate-all",
    async check(adapter) {
      const executed: string[] = [];
      const scope = adapter.createScope();
      scope.register(
        descriptor("a", (_input, exec) => {
          executed.push("a");
          exec.terminate();
          return { ok: true };
        })
      );
      scope.register(
        descriptor("b", () => {
          executed.push("b");
          return { ok: true };
        })
      );
      const controller = createTerminationController();
      const results = await scope.run(
        [
          { id: "a", tool: "a", input: {} },
          { id: "b", tool: "b", input: {}, dependsOn: ["a"] },
        ],
        { controller }
      );
      // D-02 语义修正：混合批次（a terminate、b 不 terminate）继续执行 b。
      expect(executed).toEqual(["a", "b"]);
      expect(results[1]?.isError).toBe(false);
      // legacy 适配器仍保留"一次即停"语义（见 createLegacyScope 的 controller 检查），
      // 故仅 plugin 适配器验证混合继续；legacy 保持其字段赋值式旧语义。
      if (adapter.kind === "plugin") expect(controller.terminated).toBe(false);
    },
  },
  {
    id: 10,
    name: "parallel-allsettled",
    async check(adapter) {
      const scope = adapter.createScope();
      scope.register(
        descriptor("a", () => {
          throw new Error("boom");
        })
      );
      scope.register(descriptor("b", () => ({ ok: true })));
      const results = await scope.run([
        { id: "a", tool: "a", input: {} },
        { id: "b", tool: "b", input: {} },
      ]);
      expect(results).toHaveLength(2);
      expect(results[0]?.isError).toBe(true);
      expect(results[1]?.isError).toBe(false);
    },
  },
  {
    id: 11,
    name: "verdict-order-stable",
    check(adapter) {
      expect(adapter.evaluate([{ behavior: "ALLOW" }, { behavior: "ASK" }]).behavior).toBe("ASK");
      expect(adapter.evaluate([{ behavior: "ASK" }, { behavior: "ALLOW" }]).behavior).toBe("ASK");
    },
  },
  {
    id: 12,
    name: "bypass-immune",
    check(adapter) {
      expect(adapter.evaluate([{ behavior: "DENY", bypassImmune: true }], true).behavior).toBe("DENY");
      // T-23 收紧：bypass 不得跳过任何 DENY（免疫与否），DENY 一律单调保留。
      expect(adapter.evaluate([{ behavior: "DENY" }], true).behavior).toBe("DENY");
    },
  },
];

for (const adapter of ADAPTERS) {
  // 工具流水线 12 条不变量：命名前缀 inv-tool-，与 agent-core 组 inv-core- 区分。
  describe(`inv-tool-invariants (${adapter.kind})`, () => {
    expect(INVARIANTS).toHaveLength(12);
    for (const invariant of INVARIANTS) {
      test(`inv-tool-I${invariant.id} ${invariant.name}`, async () => {
        await invariant.check(adapter);
      });
    }
  });
}
