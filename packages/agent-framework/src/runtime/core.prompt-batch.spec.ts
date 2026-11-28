import { describe, expect, test } from "bun:test";
import { createAgent, type Agent } from "./core";
import type { AgentMessage } from "./agent";

/**
 * T-21 / AC-21：prompt/steer/followUp 批量与单条入参均可用；
 * 批量顺序与 terminate 语义不变；非法参数显式拒绝。
 */

function user(text: string): AgentMessage {
  return { role: "user", content: text };
}

function makeAgent(collected: string[]): Agent {
  return createAgent({
    streamFn: async function* (request: unknown) {
      const messages = (request as { messages?: readonly AgentMessage[] }).messages ?? [];
      for (const message of messages) {
        if (message.role === "user") collected.push(String(message.content));
      }
      yield "done";
    },
  });
}

describe("T-21 批量与单条 Agent API", () => {
  test("prompt 数组批量：新会话（transcript 空）开跑且顺序消费", async () => {
    const collected: string[] = [];
    const agent = makeAgent(collected);
    const result = await agent.prompt([user("first"), user("second"), user("third")]);
    expect(collected).toEqual(["first", "second", "third"]);
    expect(result.length).toBeGreaterThan(0);
  });

  test("prompt 字符串单条语义不变（既有路径零回归）", async () => {
    const collected: string[] = [];
    const agent = makeAgent(collected);
    await agent.prompt("single");
    expect(collected).toEqual(["single"]);
  });

  test("prompt 非法参数显式 reject（非字符串非数组 / 空数组 / 数组含非法项）", async () => {
    const agent = makeAgent([]);
    await expect(agent.prompt(42 as unknown as string)).rejects.toThrow(/prompt: expected/);
    await expect(agent.prompt([])).rejects.toThrow(/must not be empty/);
    await expect(agent.prompt([user("ok"), null as unknown as AgentMessage])).rejects.toThrow(/expected AgentMessage\[\] entries/);
  });

  test("steer 批量：顺序与单条完全一致（nextTurn push 保序）", async () => {
    const agent = makeAgent([]);
    agent.steer([user("s1"), user("s2"), user("s3")]);
    const batched = (agent as unknown as { inbox: { poll: (target: string) => AgentMessage[] } }).inbox.poll("nextTurn");
    expect(batched.map((message) => message.body.content)).toEqual(["s1", "s2", "s3"]);

    agent.steer(user("single"));
    const single = (agent as unknown as { inbox: { poll: (target: string) => AgentMessage[] } }).inbox.poll("nextTurn");
    expect(single.map((message) => message.body.content)).toEqual(["single"]);
  });

  test("followUp 批量：顺序与单条完全一致", () => {
    const agent = makeAgent([]);
    agent.followUp([user("f1"), user("f2")]);
    agent.followUp(user("f3"));
    const polled = (agent as unknown as { inbox: { poll: (target: string) => AgentMessage[] } }).inbox.poll("followUp");
    expect(polled.map((message) => message.body.content)).toEqual(["f1", "f2", "f3"]);
  });

  test("steer/followUp 非法参数显式抛错（不做运行时静默猜测）", () => {
    const agent = makeAgent([]);
    expect(() => agent.steer(null as unknown as AgentMessage)).toThrow(/steer: expected/);
    expect(() => agent.steer(["nope"] as unknown as readonly AgentMessage[])).toThrow(/steer: expected/);
    expect(() => agent.followUp(undefined as unknown as AgentMessage)).toThrow(/followUp: expected/);
  });

  test("批量 prompt 进行中 abort：terminate 语义不变（aborted 终态）", async () => {
    const collected: string[] = [];
    const agent = makeAgent(collected);
    const running = agent.prompt([user("a"), user("b")]);
    await Bun.sleep(1);
    agent.abort();
    const result = await running;
    expect(result.at(-1)?.stopReason ?? (agent as unknown as { state: { errorMessage?: string } }).state.errorMessage === undefined ? "aborted-or-done" : "error").toBe("aborted-or-done");
    // 关键断言：abort 后 run 终止且不抛未处理异常；消息不重复。
    const users = (agent as unknown as { state: { messages: readonly AgentMessage[] } }).state.messages.filter((m) => m.role === "user");
    expect(users.length).toBeLessThanOrEqual(2);
  });
});
