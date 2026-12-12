import { describe, expect, test } from "bun:test";
import { buildTuiOptions } from "./tui-options";

describe("T-13 CLI TUI 选项接线（FR-12/14）", () => {
  test("buildTuiOptions 提供 source/commands/mode 契约且不丢旧回调", () => {
    const events: unknown[] = [];
    const agent = {
      state: { messages: [] },
      subscribe(listener: (event: unknown) => void) {
        events.push(listener);
        return () => {};
      },
    };
    const called: string[] = [];
    const options = buildTuiOptions(agent as never, "v1", (text) => { called.push(text); });

    expect(typeof options.title).toBe("string");
    expect(typeof options.source?.subscribe).toBe("function");
    expect(typeof options.commands).toBe("function");
    expect(options.mode).toBeDefined();
    expect(typeof options.onSubmit).toBe("function");
    expect(options.commandList?.length).toBeGreaterThan(0);
  });

  test("压缩事件映射为界面事件并随 source 取消订阅", () => {
    const received: unknown[] = [];
    let compaction: ((event: unknown) => void) | undefined;
    let unsubscribed = 0;
    const agent = { state: { messages: [] }, subscribe: () => () => {} };
    const options = buildTuiOptions(agent as never, "v1", () => {}, {
      compactionEvents: {
        subscribe(listener) {
          compaction = listener as never;
          return () => { unsubscribed += 1; };
        },
      },
    });
    const off = options.source?.subscribe((event) => { received.push(event); });
    compaction?.({ type: "compaction_started", threshold: 1, preTokenCount: 100 });
    compaction?.({ type: "compaction_completed", threshold: 1, preTokenCount: 100, postTokenCount: 20, uris: [], usage: {} });
    compaction?.({ type: "compaction_started", threshold: 1, preTokenCount: 5 });
    compaction?.({ type: "compaction_failed", threshold: 1, preTokenCount: 5, reason: "超限", code: "OVERFLOW" });
    expect(received).toEqual([
      { type: "compaction", id: "c1", phase: "running" },
      { type: "compaction", id: "c1", phase: "done", summary: "tokens 100 → 20" },
      { type: "compaction", id: "c2", phase: "running" },
      { type: "compaction", id: "c2", phase: "failed", error: "超限" },
    ]);
    off?.();
    expect(unsubscribed).toBe(1);
  });
  test("commands 处理器对斜杠命令分派", () => {
    const agent = { state: { messages: [] }, subscribe: () => () => {} };
    const handled: string[] = [];
    const options = buildTuiOptions(agent as never, "v1", (text) => { handled.push(text); });
    options.commands?.("/help");
    expect(handled).toContain("/help");
  });
});

