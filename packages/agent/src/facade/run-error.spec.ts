import { describe, expect, test } from "bun:test";
import { createAgent } from "../facade";
import { AGENT_ERROR_CODES } from "./types.stream";
import type { AgentEvent } from "./types.stream";

describe("运行结果判别与 run_error 事件", () => {
  test("provider error chunk 归一化为 AGENT_PROVIDER_FAILED，原始码仅作诊断", async () => {
    const agent = createAgent({ includeBuiltins: false, emissionPolicy: "direct" });
    agent.api.provideStreamFn(async function* () {
      yield { type: "error", error: { code: "provider_error", message: "safe failure", status: 503 } };
    });
    const events: AgentEvent[] = [];
    agent.subscribe((event) => { events.push(event); });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error).toMatchObject({
      code: AGENT_ERROR_CODES.PROVIDER_FAILED,
      message: "safe failure",
      sourceCode: "provider_error",
      retryable: true,
    });
    expect(events.filter((event) => event.type === "run_error")).toHaveLength(1);
  });

  test("runLoop 异常带 AGENT_RUN_FAILED 并保留已产出消息", async () => {
    const agent = createAgent({ includeBuiltins: false, emissionPolicy: "direct" });
    agent.api.provideStreamFn(async function* () { yield "done"; });
    agent.subscribe((event) => {
      if (event.type === "agent_end") throw new Error("listener boom");
    });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe(AGENT_ERROR_CODES.RUN_FAILED);
    expect(result.messages.length).toBeGreaterThan(0);
  });

  test("结构化 tool 码在异常中保留，不依赖消息文本", async () => {
    const agent = createAgent({ includeBuiltins: false, emissionPolicy: "direct" });
    agent.api.provideStreamFn(async function* () {
      throw Object.assign(new Error("Something failed"), { code: AGENT_ERROR_CODES.TOOL_FAILED });
    });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe(AGENT_ERROR_CODES.TOOL_FAILED);
    expect(result.error.sourceCode).toBeUndefined();
  });

  test("正文含 Error: 文本不会被当作运行失败", async () => {
    const agent = createAgent({ includeBuiltins: false, emissionPolicy: "direct" });
    agent.api.provideStreamFn(async function* () { yield "Error: not a real failure"; });
    const result = await agent.prompt("go");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.messages.map((message) => String(message.content))).toContain("Error: not a real failure");
  });
});
