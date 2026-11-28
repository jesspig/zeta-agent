import { describe, expect, test } from "bun:test";
import { fromPluginTool } from "./contract";
import { createToolRegistry } from "./pipeline";
import type { AgentTool, AgentToolResult } from "../types";
import type { PluginTool } from "../plugins/types";

/**
 * T-20 / AC-20：契约字段全部可从框架类型读取；旧工具（兼容签名）仍可注册。
 */

describe("T-20 统一 AgentTool 契约", () => {
  test("契约字段全部可从框架类型读取（label/prepareArguments/outputSchema/executeDetailed/replay/exposure/namespace/defaultActive）", async () => {
    const updates: unknown[] = [];
    const detailedResult: AgentToolResult<string> = {
      content: "done",
      details: { raw: "ok" },
      structuredContent: { ok: true },
      usage: { totalTokens: 3 },
      isError: false,
    };
    const tool: AgentTool<{ q: string }, string> = {
      name: "contract-tool",
      label: "Contract Tool",
      prepareArguments: (args) => ({ q: String((args as { q?: unknown }).q ?? "").trim() }),
      outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      execute: (input) => `legacy:${input.q}`,
      executeDetailed: async (id, params, _signal, onUpdate) => {
        onUpdate?.(id);
        updates.push(params);
        return detailedResult;
      },
      replay: "safe",
      executionMode: "parallel",
      exposure: "direct",
      namespace: "ns.demo",
      defaultActive: true,
    };
    // 字段可读性：逐字段断言（AC-20 第一分句）。
    expect(tool.label).toBe("Contract Tool");
    expect(tool.prepareArguments?.({ q: " x " })).toEqual({ q: "x" });
    expect(tool.outputSchema).toBeTypeOf("object");
    expect(tool.replay).toBe("safe");
    expect(tool.executionMode).toBe("parallel");
    expect(tool.exposure).toBe("direct");
    expect(tool.namespace).toBe("ns.demo");
    expect(tool.defaultActive).toBe(true);
    // 契约签名可独立调用：id/params/signal/onUpdate 与 AgentToolResult。
    const result = await tool.executeDetailed!("call-1", { q: "a" }, undefined, (u) => updates.push(u));
    expect(result.content).toBe("done");
    expect(result.structuredContent).toEqual({ ok: true });
    expect(updates).toContain("call-1");
  });

  test("旧工具（兼容签名）仍可注册：framework 注册表零回归", () => {
    const legacy: AgentTool<{ x: number }> = {
      name: "legacy-tool",
      execute: (input) => input.x + 1,
    };
    const registry = createToolRegistry();
    const stop = registry.registerTool({
      name: legacy.name,
      inputSchema: { type: "object", properties: { x: { type: "number" } }, required: ["x"] },
      execute: (input) => legacy.execute(input as { x: number }),
    });
    expect(registry.getTool("legacy-tool")).toBeDefined();
    expect(
      registry.getTool("legacy-tool")?.execute({ x: 41 }, { onUpdate: () => {}, terminate: () => {}, terminated: () => false }),
    ).toBe(42);
    stop();
    expect(registry.getTool("legacy-tool")).toBeUndefined();
  });

  test("fromPluginTool 兼容投影：已发布 PluginTool 零改造接入统一契约", () => {
    const plugin: PluginTool<number> = {
      name: "plugin-echo",
      description: "Echo a number",
      outputSchema: { type: "object" },
      execute: (input) => input * 2,
    };
    const projected = fromPluginTool(plugin);
    expect(projected.name).toBe("plugin-echo");
    expect(projected.label).toBe("Echo a number");
    expect(projected.outputSchema).toEqual({ type: "object" });
    // execute 兼容签名原样保留：插件代码零改造。
    expect(projected.execute(21)).toBe(42);
    // 不发明语义：投影对象不带契约面虚字段（executeDetailed 不存在就是不存在）。
    expect("executeDetailed" in projected).toBe(false);
  });

  test("replay 声明由框架类型承载、解释权在持久化插件（步骤 3）", () => {
    const neverReplay: AgentTool = { name: "nr", execute: () => 1, replay: "never" };
    const safeReplay: AgentTool = { name: "sr", execute: () => 2, replay: "safe" };
    expect(neverReplay.replay).toBe("never");
    expect(safeReplay.replay).toBe("safe");
    // 未声明时字段缺省（框架不代答）。
    const bare: AgentTool = { name: "x", execute: () => 3 };
    expect("replay" in bare).toBe(false);
  });
});
