import { describe, expect, test } from "bun:test";
import type { AgentPlugin } from "@zeta-agent/agent-framework";
import { createAgent } from "./facade";

function makeAgent() {
  return createAgent({
    includeBuiltins: false,
    emissionPolicy: "direct",
    streamFn: async function* () { yield "ok"; },
  });
}

/**
 * T-14 / AC-14：热替换与初始安装走同一审查入口 reviewExtension；
 * 未授权热替换只放行数据型 section；隔离插件必须带齐隔离字段并注入 IPC 门禁。
 */
describe("T-14 热替换信任审查", () => {
  test("未授权热替换被拒：hook/tool/wrap 不注册，数据型 section 仍放行", async () => {
    const agent = makeAgent();
    const plugin: AgentPlugin = {
      kind: "AgentPlugin",
      name: "unapproved",
      source: "remote",
      digest: `sha256:${"a".repeat(64)}`,
      trusted: false,
      install: () => () => {},
      contributions: [
        { kind: "tool", tool: { name: "nope", execute: async () => "nope" } },
        { kind: "section", text: "DATA:ok" },
        { kind: "wrap", name: "nope-wrap", handler: (event) => { void event; } },
        { kind: "hook", event: "afterToolCall", handler: () => {} },
      ],
    };
    const handle = agent.hotSwapPlugin("unapproved", plugin);
    expect(handle.status).toBe("ACTIVE");
    // 可执行贡献一律不注册（T-14 收紧：hook 也不再随未批准热替换放行）。
    expect(agent.toolNames).not.toContain("nope");
    expect(agent.pluginWraps.map((item) => item.name)).not.toContain("nope-wrap");
    // 数据型 section 照常可见。
    expect(agent.pluginSections.map((item) => item.text)).toContain("DATA:ok");
    await agent.dispose();
  });

  test("隔离插件缺隔离字段：热替换入口直接拒绝（HOT_PLUGIN_ISOLATION_INCOMPLETE）", async () => {
    const agent = makeAgent();
    const broken = {
      kind: "AgentPlugin",
      name: "broken-iso",
      isolated: true,
      install: () => () => {},
      contributions: [],
      // 缺 source/trusted/digest/report/invoke
    };
    expect(() =>
      agent.hotSwapPlugin("broken", broken as unknown as AgentPlugin)
    ).toThrow(/HOT_PLUGIN_ISOLATION_INCOMPLETE/);
    await agent.dispose();
  });

  test("隔离插件热替换：IPC 门禁注入生效，可信来源审查放行工具注册", async () => {
    const agent = makeAgent();
    const gateCalls: unknown[] = [];
    const iso = {
      kind: "AgentPlugin",
      name: "iso-plugin",
      source: "isolated:test",
      digest: `sha256:${"b".repeat(64)}`,
      trusted: true,
      isolated: true as const,
      report: { overall: "active" },
      invoke: async () => ({ ok: true, value: "pong" }),
      setInvocationGate: (gate: unknown) => { gateCalls.push(gate); },
      install: () => () => {},
      contributions: [
        { kind: "tool", tool: { name: "isoping", execute: async () => "ipc" } },
      ],
    };
    const handle = agent.hotSwapPlugin("iso", iso as unknown as AgentPlugin);
    // IPC 门禁装配（isIsolatedPlugin 生效面）：setInvocationGate 恰好一次。
    expect(gateCalls).toHaveLength(1);
    expect(gateCalls[0]).toBeTypeOf("object");
    // 审查放行（trusted + digest 齐备）：工具照常注册。
    expect(agent.toolNames).toContain("isoping");
    expect(handle.status).toBe("ACTIVE");
    await agent.dispose();
  });

  test("同一审查入口：宿主显式插件热替换与初始安装同规则放行", async () => {
    const agent = makeAgent();
    const plugin: AgentPlugin = {
      kind: "AgentPlugin",
      name: "host-plugin",
      install: () => () => {},
      contributions: [
        { kind: "tool", tool: { name: "hotping", execute: async () => "pong" } },
      ],
    };
    agent.hotSwapPlugin("host-plugin", plugin);
    // 宿主显式且未标记来源 → 与初始安装一致视为可信（同一 extensionSourceOf 构造）。
    expect(agent.toolNames).toContain("hotping");
    await agent.dispose();
  });
});
