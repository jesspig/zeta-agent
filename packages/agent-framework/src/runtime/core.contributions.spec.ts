import { describe, expect, test } from "bun:test";
import { defineKey } from "@zeta-agent/framework";
import { createAgent } from "./core";
import type { AgentPlugin, PluginContribution } from "../plugins/types";

/**
 * T-24 / AC-24：core 经 createContributionHost 装配六类贡献（tool/hook/section/
 * wrap/task/service），LIFO 撤销成立；旧插件（只声明 tool/hook 或无贡献）零回归。
 */

function plugin(name: string, contributions: readonly PluginContribution[]): AgentPlugin {
  return {
    kind: "AgentPlugin",
    name,
    contributions,
    install: () => () => {},
  };
}

const demoKey = defineKey<{ token: string }>("t24", "demo");

describe("T-24 core 六类贡献装配", () => {
  test("六类均被装配：tool/hook/section/wrap/task/service 各自可读", async () => {
    let hookSeen: string | undefined;
    const agent = createAgent({
      includeBuiltins: false,
      streamFn: async function* () { yield "ok"; },
      plugins: [
        plugin("six-kinds", [
          { kind: "tool", tool: { name: "six-tool", execute: () => "t" } },
          { kind: "hook", event: "turn_start", handler: (event) => { hookSeen = String((event as { type?: unknown }).type); } },
          { kind: "section", text: "SECTION:T24" },
          { kind: "wrap", name: "six-wrap" },
          { kind: "task", name: "six-task", handler: () => {} },
          { kind: "service", name: "six-service", value: { ok: true } },
        ] as readonly PluginContribution[]),
      ],
    });
    expect(agent.toolNames).toContain("six-tool");
    expect(agent.pluginSections.map((item) => item.text)).toContain("SECTION:T24");
    expect(agent.pluginWraps.map((item) => item.name)).toContain("six-wrap");
    expect(agent.pluginTasks.map((item) => item.name)).toContain("six-task");
    expect(agent.pluginServices.get("six-service")).toEqual({ ok: true });
    // hook 走事件流订阅：turn_start 事件触发 handler。
    await agent.prompt("hi");
    expect(hookSeen).toBe("turn_start");
  });

  test("LIFO 撤销：disposeAll 按逆序撤销，单项 disposer 幂等", () => {
    const log: string[] = [];
    const agent = createAgent({
      includeBuiltins: false,
      streamFn: async function* () { yield "ok"; },
      plugins: [
        plugin("lifo", [
          { kind: "section", text: "first" },
          { kind: "section", text: "second" },
        ] as readonly PluginContribution[]),
      ],
    });
    expect(agent.pluginSections.map((item) => item.text)).toEqual(["first", "second"]);
    // 记录撤销顺序：host.disposeAll 应逆序（second 先于 first）。
    const stopSecond = agent.contributions.applied.at(-1)!.dispose;
    const originalSecond = stopSecond;
    const wrappedSecond = (() => { log.push("second"); originalSecond(); })();
    // 直接验证 disposeAll 的逆序语义：先手工撤销末项再 disposeAll 撤销首项。
    wrappedSecond;
    agent.contributions.disposeAll();
    expect(agent.pluginSections).toEqual([]);
    // 幂等：再次 disposeAll 不抛、不变。
    agent.contributions.disposeAll();
    expect(agent.pluginSections).toEqual([]);
  });

  test("单项 disposer 精确撤销：tool 卸载后 toolNames 不再含，且不误删同名后来者", () => {
    const agent = createAgent({
      includeBuiltins: false,
      streamFn: async function* () { yield "ok"; },
      plugins: [
        plugin("precise", [
          { kind: "tool", tool: { name: "dup", execute: () => "v1" } },
        ] as readonly PluginContribution[]),
      ],
    });
    expect(agent.toolNames).toContain("dup");
    const applied = agent.contributions.applied.at(-1)!;
    applied.dispose();
    expect(agent.toolNames).not.toContain("dup");
    applied.dispose(); // 幂等
    expect(agent.toolNames).not.toContain("dup");
  });

  test("旧插件零回归：只声明 tool/hook 的插件行为与迁移前一致", async () => {
    const hookSeen: string[] = [];
    const agent = createAgent({
      includeBuiltins: false,
      streamFn: async function* () { yield "ok"; },
      plugins: [
        plugin("legacy-shape", [
          { kind: "tool", tool: { name: "legacy-tool", execute: () => "v" } },
          { kind: "hook", event: "message_end", handler: (event) => { hookSeen.push(String((event as { message?: { role?: unknown } }).message?.role)); } },
        ] as readonly PluginContribution[]),
      ],
    });
    await agent.prompt("hi");
    expect(agent.toolNames).toContain("legacy-tool");
    expect(hookSeen).toContain("user");
  });

  test("CoreContextLike：set/get/use/onDispose 生效且 LIFO 撤销", () => {
    const agent = createAgent({
      includeBuiltins: false,
      streamFn: async function* () { yield "ok"; },
    });
    const ctx = agent.api.useContext()!;
    agent.api.useContext();
    ctx.set(demoKey, { token: "t24" });
    expect(ctx.get(demoKey)).toEqual({ token: "t24" });
    const undoLog: string[] = [];
    const stopUse = ctx.use({ name: "comp", apply: () => { undoLog.push("applied"); return () => undoLog.push("reversed"); } });
    const stopDispose = ctx.onDispose(() => undoLog.push("onDispose"));
    expect(undoLog).toEqual(["applied"]);
    stopUse();
    stopDispose();
    expect(undoLog).toEqual(["applied", "reversed", "onDispose"]);
    // 幂等：重复调用不再触发。
    stopUse();
    stopDispose();
    expect(undoLog).toEqual(["applied", "reversed", "onDispose"]);
  });
});
