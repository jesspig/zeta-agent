import { describe, expect, test } from "bun:test";
import { runLoop } from "./loop";
import { AgentPluginManager } from "../plugins/manager";
import type { InvariantCase, PluginDecisionInput, RuntimeOptions, LegacyFactory, PluginFactory } from "./invariants-runtime-helpers.spec";

export function registerStructureTests(api: {
  readonly cases: readonly InvariantCase[];
  readonly makeLegacyRuntime: LegacyFactory;
  readonly makePluginRuntime: PluginFactory;
}): void {
  const { cases, makeLegacyRuntime, makePluginRuntime } = api;
  describe("T-01 agent-core 不变量双版结构", () => {
    test("inv-core-structure: 每组 12 条 × 2 版，且两版断言体互不共享", () => {
      expect(cases).toHaveLength(12);
      expect(new Set(cases.map((item) => item.id))).toEqual(
        new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
      );
      for (const item of cases) {
        expect(typeof item.legacy).toBe("function");
        expect(typeof item.plugin).toBe("function");
        expect(item.legacy).not.toBe(item.plugin);
      }
    });
  });
  
  describe("T-03 CR-39 两版断言独立性", () => {
    test("inv-core-independent: 两版断言体各自内联断言，不共享 check(mode) 委托", () => {
      for (const item of cases) {
        const legacySrc = item.legacy.toString();
        const pluginSrc = item.plugin.toString();
        expect(legacySrc).not.toMatch(/check\(mode\)/);
        expect(pluginSrc).not.toMatch(/check\(mode\)/);
        expect(legacySrc).toContain("expect(");
        expect(pluginSrc).toContain("expect(");
        expect(item.legacy).not.toBe(item.plugin);
        expect(legacySrc).toContain("legacyHookProbe");
        expect(pluginSrc).toContain("pluginHookProbe");
      }
    });
  });
  
  describe("T-04 真插件管线边界", () => {
    test("inv-core-plugin-pipeline: plugin 构造经插件管理器 decision 链，legacy 保留字段赋值", () => {
      const pluginCtor = makePluginRuntime.toString();
      expect(pluginCtor).toContain("AgentPluginManager");
      expect(pluginCtor).toContain("addHook");
      expect(pluginCtor).toContain("manager.run");
      const legacyCtor = makeLegacyRuntime.toString();
      expect(legacyCtor).toContain("finishTurn");
      expect(legacyCtor).not.toContain("AgentPluginManager");
    });
  
    test("inv-core-no-decision-field: plugin 断言体不含 decision 字段赋值", () => {
      for (const item of cases) {
        const pluginSrc = item.plugin.toString();
        expect(pluginSrc).not.toContain("decision:");
        expect(pluginSrc).not.toMatch(/\.decision\s*=/);
      }
    });
  });
  
  describe("T-07 manager 链与不变量", () => {
    test("inv-core-hook-no-throw: 抛错 hook 被归一化，健康 hook 与终局继续", async () => {
      let broken = false;
      let healthy = false;
      const { runtime, manager, order } = makePluginRuntime({
        decisionPlugin: () => {
          broken = true;
          throw new Error("decision hook down");
        },
      });
      manager.addHook<PluginDecisionInput>("decision", (input) => {
        healthy = true;
        return input;
      }, 200, "healthy");
  
      await runLoop(runtime);
      expect(broken).toBe(true);
      expect(healthy).toBe(true);
      expect(manager.chain("decision").lastFailures).toHaveLength(1);
      expect(order).toContain("agent_end");
    });
  
    test("inv-core-hook-cycle: 环内条目隔离，其他 hook 与终局继续", async () => {
      const manager = new AgentPluginManager();
      manager.addHook<string>("decision", (input) => `${input}-a`, 1, "a", { dependsOn: ["b"] });
      manager.addHook<string>("decision", (input) => `${input}-b`, 2, "b", { dependsOn: ["a"] });
      manager.addHook<string>("decision", (input) => `${input}-safe`, 3, "safe");
  
      expect(manager.cycleReport).toHaveLength(1);
      expect(await manager.run("decision", "x")).toBe("x-safe");
    });
  });
}
