import { describe, expect, test } from "bun:test";
import * as api from "./index";
import type { PluginTool } from "./plugins/types";

interface EchoInput {
  readonly q: string;
}

function echoPlugin(calls: unknown[]): PluginTool<EchoInput> {
  return {
    name: "adapter-echo",
    description: "插件回显",
    outputSchema: { echoed: "string" },
    async execute(input) {
      calls.push({ ...input });
      return { echoed: input.q };
    },
  };
}

describe("agent-framework 根入口适配器断言", () => {
  test("显式根入口暴露真实适配器 API（不是空壳 re-export）", () => {
    for (const name of [
      "fromPluginTool",
      "createToolRegistry",
      "createPermissionGuard",
      "executeBatch",
      "createAgentPluginManager",
      "evaluatePluginSource",
      "runLoop",
    ]) {
      expect(typeof (api as Record<string, unknown>)[name]).toBe("function");
    }
  });

  test("PluginTool → AgentTool 适配保持 name/description/execute，不伪造未声明字段", async () => {
    const calls: unknown[] = [];
    const adapted = api.fromPluginTool(echoPlugin(calls));
    expect(adapted.name).toBe("adapter-echo");
    expect(adapted.label).toBe("插件回显");
    expect(adapted.outputSchema).toEqual({ echoed: "string" });
    expect(adapted.executeDetailed).toBeUndefined();
    expect(adapted.executionMode).toBeUndefined();
    expect(await adapted.execute({ q: "hi" })).toEqual({ echoed: "hi" });
    expect(calls).toEqual([{ q: "hi" }]);
  });

  test("适配后的插件工具由统一注册表真实消费并产出结果", async () => {
    const calls: unknown[] = [];
    const adapted = api.fromPluginTool(echoPlugin(calls));
    const registry = api.createToolRegistry();
    registry.registerTool({
      name: adapted.name,
      inputSchema: ["q"],
      execute: (input) => adapted.execute(input as unknown as EchoInput),
    });

    const results = await api.executeBatch(
      [{ id: "call-1", tool: adapted.name, input: { q: "hello" } }],
      { registry },
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.callId).toBe("call-1");
    expect(results[0]?.isError).not.toBe(true);
    expect(results[0]?.output).toEqual({ echoed: "hello" });
    expect(calls).toEqual([{ q: "hello" }]);
  });
});
