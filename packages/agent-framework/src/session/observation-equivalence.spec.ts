/**
 * T-10 观察等价测试（旧 A18 绑定）：typed recap 六段投影与外置取回路径对同一
 * SurfaceEntry 集合必须观察等价——不丢条目、不重复、正文逐字一致。
 */
import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "../runtime/agent";
import type { SurfaceEntry } from "./surface";
import { RECAP_SEGMENTS, assertRecap } from "./surface";
import { classifyRecap, messageBoundaryTail, textOf } from "./recap";

const msg = (message: AgentMessage): SurfaceEntry => ({ kind: "message", message });

function scenario(): SurfaceEntry[] {
  return [
    msg({ role: "system", content: "SHIP IT" }),
    msg({ role: "assistant", content: "editing", toolCalls: [{ id: "c1", name: "edit", arguments: '{"path":"a.ts"}' }] }),
    msg({ role: "toolResult", content: "done", toolCallId: "c1", toolName: "edit" }),
    msg({ role: "user", content: "now verify" }),
    msg({ role: "assistant", content: "checking", toolCalls: [{ id: "c2", name: "bash", arguments: '{"cmd":"bun test"}' }] }),
    msg({ role: "toolResult", content: "pass", toolCallId: "c2", toolName: "bash" }),
    msg({ role: "user", content: "summarize" }),
  ];
}

describe("T-10 观察等价：typed recap 投影与外置取回", () => {
  test("typed recap 覆盖全部六段且断言通过", () => {
    const recap = classifyRecap(scenario(), ["workspace:///a"]);
    assertRecap(recap);
    for (const segment of RECAP_SEGMENTS) {
      expect(recap[segment]).toBeDefined();
    }
    expect(recap.objective).toBe("SHIP IT");
  });

  test("外置取回（messageBoundaryTail）与原文尾部逐字等价且无重复", () => {
    const entries = scenario();
    const textOfEntry = (entry: SurfaceEntry) => textOf((entry as { message: { content: unknown } }).message.content);
    const tail = messageBoundaryTail(entries, 3);
    // 外置取回的是原文条目：与 entries 尾部对应位置逐字一致
    const sourceTexts = entries.slice(-3).map(textOfEntry);
    expect(tail.map(textOfEntry)).toEqual(sourceTexts);
    // 无重复：本场景各条目文本互不相同，取回集合长度与去重后一致
    expect(new Set(tail.map(textOfEntry)).size).toBe(tail.length);
    const recap = classifyRecap(entries, ["workspace:///a"]);
    const allTexts = entries.map(textOfEntry);
    // 投影文本都必须能在外置原文集合中找到（观察等价：投影不发明内容）
    for (const text of recap.establishedFacts.map((fact) => fact.text)) {
      expect(allTexts.some((source) => source.includes(text) || text.includes(source))).toBe(true);
    }
  });

  test("取回窗口收缩到零不产生越界或幻影条目", () => {
    const entries = scenario();
    expect(messageBoundaryTail(entries, 0)).toEqual([]);
    const whole = messageBoundaryTail(entries, entries.length);
    expect(whole.length).toBe(entries.length);
  });
});
