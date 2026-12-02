import { describe, expect, test } from "bun:test";
import { createAgent } from "../facade";
import type { AgentEvent } from "../facade/types.stream";

describe("运行结果判别与 run_error 事件", () => {
  test("provider error chunk 保留 code，返回 ok=false 且只发一次 run_error", async () => {
    const agent = createAgent({
      includeBuiltins: false,
      emissionPolicy: "direct",
    });
    agent.api.provideStreamFn(async function* () { yield { type: "error", error: { code: "provider_error", message: "safe failure" } }; });
    const events: AgentEvent[] = [];
    agent.subscribe((event) => { events.push(event); });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ code: "provider_error", message: "safe failure" });
    expect(events.filter((event) => event.type === "run_error")).toHaveLength(1);
  });

  test("runLoop 异常带 AGENT_RUN_FAILED 并保留已产出消息", async () => {
    const agent = createAgent({
      includeBuiltins: false,
      emissionPolicy: "direct",
    });
    agent.api.provideStreamFn(async function* () { throw new Error("boom"); });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("AGENT_RUN_FAILED");
    expect(result.length).toBeGreaterThan(0);
  });
});
