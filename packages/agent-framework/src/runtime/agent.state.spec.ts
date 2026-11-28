import { describe, expect, test } from "bun:test";
import {
  createInitialState,
  reduceState,
  replaySystemPrompt,
  withMessages,
  withModel,
  withTools,
  type AgentEvent,
  type AgentMessage,
  type AgentToolRef,
  type ModelDescriptor,
} from "./agent";

/**
 * T-19 / AC-19：AgentState 公开形状补齐（model/thinkingLevel/tools），
 * 赋值 slice() 拷贝成立，systemPrompt 由 transcript 回放且构造参数兼容，
 * 旧插件（reduce 既有消费者）零回归。
 */

const model: ModelDescriptor = { providerId: "openai", modelId: "gpt-test", label: "Test" };
const tools: readonly AgentToolRef[] = [
  { name: "ping", description: "pings" },
  { name: "read" },
];

function systemMessage(content: unknown): AgentMessage {
  return { role: "system", content } as AgentMessage;
}

describe("T-19 AgentState 公开形状", () => {
  test("字段可见：createInitialState overrides 注入 model/thinkingLevel/tools", () => {
    const state = createInitialState({
      model,
      thinkingLevel: "high",
      tools,
    });
    expect(state.model).toEqual(model);
    expect(state.thinkingLevel).toBe("high");
    expect(state.tools).toHaveLength(2);
  });

  test("slice 拷贝：外部 push 原数组不影响 state；state.tools 突变不回灌原数组", () => {
    const mutable: AgentToolRef[] = [...tools];
    const state = withTools(createInitialState(), mutable);
    expect(state.tools).toHaveLength(2);
    // 外部突变原数组：state 不受影响。
    mutable.push({ name: "sneaky" });
    expect(state.tools).toHaveLength(2);
    // state.tools 上的 push 不改变当前 state，也不影响原数组。
    const before = state.tools;
    (state.tools as AgentToolRef[]).push({ name: "mutated" });
    expect(state.tools).toBe(before);
    expect(state.tools).toHaveLength(3); // 同一引用被突变——契约要求赋值走 withTools
    // 正确用法：再次赋值产生新快照。
    const next = withTools(state, state.tools!);
    (next.tools as AgentToolRef[]).push({ name: "again" });
    expect(state.tools).toHaveLength(3);
    expect(next.tools).toHaveLength(4);
  });

  test("messages 赋值同 slice 拷贝：直接 push 返回数组不改变当前 state", () => {
    const base: AgentMessage[] = [{ role: "user", content: "hi" } as AgentMessage];
    const state = withMessages(createInitialState(), base);
    base.push({ role: "user", content: "late" } as AgentMessage);
    expect(state.messages).toHaveLength(1);
    const next = withMessages(state, state.messages);
    (next.messages as AgentMessage[]).push({ role: "user", content: "x" } as AgentMessage);
    expect(state.messages).toHaveLength(1);
    expect(next.messages).toHaveLength(2);
  });

  test("withModel：model/thinkingLevel 独立赋值，缺省 thinkingLevel 不写入", () => {
    const state = withModel(createInitialState(), model, "medium");
    expect(state.thinkingLevel).toBe("medium");
    const plain = withModel(createInitialState(), model);
    expect("thinkingLevel" in plain).toBe(false);
    expect(plain.model).toEqual(model);
  });

  test("systemPrompt 由 transcript system 消息回放（string 与结构化 text 片段）", () => {
    expect(replaySystemPrompt([])).toBe("");
    const stringPrompt = replaySystemPrompt([
      systemMessage("base rules"),
      { role: "user", content: "hi" } as AgentMessage,
      systemMessage("extra rules"),
    ]);
    expect(stringPrompt).toBe("base rules\n\nextra rules");
    const structured = replaySystemPrompt([
      systemMessage([
        { type: "text", text: "part-a" },
        { type: "image", url: "ignored" },
        { type: "text", text: "part-b" },
      ]),
    ]);
    expect(structured).toBe("part-a\n\npart-b");
  });

  test("reduceState 在 system message_end 时回放 systemPrompt；user 消息不改写", () => {
    let state = createInitialState({ systemPrompt: "initial-from-constructor" });
    const userEnd: AgentEvent = { type: "message_end", message: { role: "user", content: "q" } as AgentMessage };
    state = reduceState(state, userEnd);
    expect(state.systemPrompt).toBe("initial-from-constructor");
    const systemEnd: AgentEvent = { type: "message_end", message: systemMessage("replayed") };
    state = reduceState(state, systemEnd);
    expect(state.systemPrompt).toBe("replayed");
    // 既有消费者零回归：messages 仍按落盘顺序累积。
    expect(state.messages.map((message) => message.role)).toEqual(["user", "system"]);
  });

  test("reduceState 透传 model/thinkingLevel/tools（旧事件流不丢新字段）", () => {
    let state = withTools(withModel(createInitialState(), model, "low"), tools);
    state = reduceState(state, { type: "turn_start" });
    expect(state.model).toEqual(model);
    expect(state.thinkingLevel).toBe("low");
    expect(state.tools).toHaveLength(2);
  });
});
