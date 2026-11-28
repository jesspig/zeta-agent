import { describe, expect, test } from "bun:test";
import { createPermissionGuard } from "@zeta-agent/agent-framework";
import { createAgent } from "./facade";
import type { AgentStreamFn } from "./facade";

/**
 * T-23 / AC-23：顺序可声明；DENY 不可被 ALLOW/bypass 提升；bypass 不跳过 DENY；
 * BeforeHook 返回 GateDecision 门禁生效（block 即无工具执行 → turn 自然终止）。
 */

describe("T-23 单调权限裁决", () => {
  const guard = createPermissionGuard();

  test("任意 listener 顺序：DENY 与 ALLOW 同现时 winner 恒为 DENY（不翻回）", () => {
    const deny = { behavior: "DENY" as const, reason: "policy" };
    const allow = { behavior: "ALLOW" as const };
    expect(guard.evaluate([allow, deny]).behavior).toBe("DENY");
    expect(guard.evaluate([deny, allow]).behavior).toBe("DENY");
    expect(guard.evaluate([allow, deny, allow, allow]).behavior).toBe("DENY");
    expect(guard.evaluate([allow]).behavior).toBe("ALLOW");
  });

  test("bypass 负向：DENY 无论是否 bypass-immune 都不被跳过（AC-23 第二分句）", () => {
    const deny = { behavior: "DENY" as const, reason: "plain-deny" };
    const denyImmune = { behavior: "DENY" as const, bypassImmune: true };
    const allow = { behavior: "ALLOW" as const };
    // 非免疫 DENY + bypass：仍 DENY（旧实现会跳过 → 提权漏洞已移除）。
    expect(guard.evaluate([deny, allow], { bypass: true }).behavior).toBe("DENY");
    expect(guard.evaluate([allow, deny], { bypass: true }).behavior).toBe("DENY");
    expect(guard.evaluate([denyImmune], { bypass: true }).behavior).toBe("DENY");
  });

  test("bypass 语义保留：只跳过非免疫 ASK（免确认），免疫 ASK 不可跳过", () => {
    const ask = { behavior: "ASK" as const };
    const askImmune = { behavior: "ASK" as const, bypassImmune: true };
    expect(guard.evaluate([ask], { bypass: true }).behavior).toBe("PASSTHROUGH");
    expect(guard.evaluate([askImmune], { bypass: true }).behavior).toBe("ASK");
    expect(guard.evaluate([ask]).behavior).toBe("ASK");
  });

  test("beforeToolCall 返回 GateDecision：block 门禁生效，工具不执行", async () => {
    let turn = 0;
    const executed: string[] = [];
    const agent = createAgent({
      includeBuiltins: false,
      emissionPolicy: "direct",
      streamFn: (async function* () {
        turn += 1;
        if (turn === 1) {
          yield { type: "tool_call", id: "c1", name: "ping", arguments: "{}" };
          return;
        }
        yield "done";
      }) as unknown as AgentStreamFn,
    });
    agent.api.registerTool({ name: "ping", execute: () => { executed.push("ping"); return "pong"; } } as never);
    const dispose = agent.api.addBeforeToolCall(() => ({ block: true, reason: "GATE_TEST_DENY" }));
    try {
      await agent.prompt("go");
    } finally {
      dispose();
    }
    expect(executed).toEqual([]);
    await agent.dispose();
  });

  test("beforeToolCall 未阻塞时工具照常执行（冒进守卫零误伤）", async () => {
    let turn = 0;
    const executed: string[] = [];
    const agent = createAgent({
      includeBuiltins: false,
      emissionPolicy: "direct",
      streamFn: (async function* () {
        turn += 1;
        if (turn === 1) {
          yield { type: "tool_call", id: "c1", name: "ping", arguments: "{}" };
          return;
        }
        yield "done";
      }) as unknown as AgentStreamFn,
    });
    agent.api.registerTool({ name: "ping", execute: () => { executed.push("ping"); return "pong"; } } as never);
    const dispose = agent.api.addBeforeToolCall(() => {});
    try {
      await agent.prompt("go");
    } finally {
      dispose();
    }
    expect(executed).toEqual(["ping"]);
    await agent.dispose();
  });
});
