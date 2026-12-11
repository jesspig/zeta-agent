import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentEvent } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";
import { createSignal, type EventSource } from "./signal";

function eventSource() {
  const s = createSignal<AgentEvent | null>(null);
  const source: EventSource = {
    subscribe(listener) {
      return s.subscribe((e) => {
        if (e) listener(e);
      });
    },
  };
  return { source, emit: (event: AgentEvent) => s.set(event) };
}

test("通知顺序：中途产生的通知插回当时位置，而非恒定在对话末尾", async () => {
  const { source, emit } = eventSource();
  let push: ((message: { readonly role: string; readonly content: unknown }) => void) | undefined;
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={source}
        onPush={(sink) => {
          push = sink;
        }}
        onSubmit={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 90, height: 24 },
  );
  try {
    await setup.renderOnce();
    emit({ type: "message_start", message: { role: "user", content: "第一问探针" } });
    emit({ type: "message_end", message: { role: "user", content: "第一问探针" } });
    await setup.waitForFrame((frame) => frame.includes("第一问探针"));
    push?.({ role: "notice", content: "中途通知探针" });
    emit({ type: "message_start", message: { role: "assistant", content: "第一答探针" } });
    emit({ type: "message_end", message: { role: "assistant", content: "第一答探针" } });
    await setup.waitForFrame((frame) => frame.includes("第一答探针") && frame.includes("中途通知探针"));
    const frame = setup.captureCharFrame();
    const q = frame.indexOf("第一问探针");
    const n = frame.indexOf("中途通知探针");
    const a = frame.indexOf("第一答探针");
    expect(q).toBeGreaterThanOrEqual(0);
    expect(n).toBeGreaterThan(q);
    expect(a).toBeGreaterThan(n);
  } finally {
    setup.renderer.destroy();
  }
});
