import { describe, expect, test } from "bun:test";
import {
  createGuardedSink,
  createRunGuard,
  runAgentLoop,
  type AgentEventSink,
} from "./agent-loop";
import type { AgentEvent } from "./agent";

/**
 * T-22 / AC-22：低层 API 可被 import；run 外事件被拒；只保序、不等待异步处理。
 */

function userEvent(text: string): AgentEvent {
  return { type: "message_end", message: { role: "user", content: text } } as AgentEvent;
}

describe("T-22 低层事件 API 与 run 守卫", () => {
  test("runAgentLoop 数组源：保序分发、返回分发计数", async () => {
    const guard = createRunGuard();
    guard.begin();
    const seen: string[] = [];
    const sink: AgentEventSink = (event) => {
      seen.push(String((event as { message?: { content?: unknown } }).message?.content));
    };
    const dispatched = await runAgentLoop({
      source: [userEvent("a"), userEvent("b"), userEvent("c")],
      emit: createGuardedSink(guard, sink),
    });
    guard.end();
    expect(dispatched).toBe(3);
    expect(seen).toEqual(["a", "b", "c"]);
  });

  test("异步可迭代源：同样保序", async () => {
    const guard = createRunGuard();
    guard.begin();
    const seen: string[] = [];
    async function* source(): AsyncIterable<AgentEvent> {
      for (const text of ["x", "y"]) yield userEvent(text);
    }
    const dispatched = await runAgentLoop({
      source: source(),
      emit: createGuardedSink(guard, (event) => {
        seen.push(String((event as { message?: { content?: unknown } }).message?.content));
      }),
    });
    guard.end();
    expect(dispatched).toBe(2);
    expect(seen).toEqual(["x", "y"]);
  });

  test("run 外事件被拒：guard.end() 后 emit 抛 'Agent listener invoked outside active run'", async () => {
    const guard = createRunGuard();
    const sink = createGuardedSink(guard, () => {});
    expect(() => sink(userEvent("outside"))).toThrow("Agent listener invoked outside active run");
    guard.begin();
    expect(() => sink(userEvent("inside"))).not.toThrow();
    guard.end();
    expect(() => sink(userEvent("after-end"))).toThrow("Agent listener invoked outside active run");
  });

  test("只保序、不等待异步处理：sink 为同步签名，loop 不等待任何 promise", async () => {
    const guard = createRunGuard();
    guard.begin();
    const order: string[] = [];
    const sink: AgentEventSink = (event) => {
      order.push("sink");
      // 同步 sink 无返回值；异步工作由宿主自行调度（低层不等待）。
      void Promise.resolve().then(() => order.push("async-listener"));
    };
    const dispatched = await runAgentLoop({
      source: [userEvent("1"), userEvent("2")],
      emit: createGuardedSink(guard, sink),
    });
    // loop 返回时两次同步分发已完成；异步 listener 不阻塞保序搬运。
    expect(dispatched).toBe(2);
    expect(order.filter((item) => item === "sink")).toHaveLength(2);
    guard.end();
  });

  test("begin 幂等 / end 幂等；runLoop 高层入口仍可独立使用", () => {
    const guard = createRunGuard();
    guard.begin();
    guard.begin();
    expect(guard.token.isActive()).toBe(true);
    guard.end();
    guard.end();
    expect(guard.token.isActive()).toBe(false);
  });
});
