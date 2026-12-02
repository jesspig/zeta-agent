import { expect, test } from "bun:test";
import { assertNoResidue, assertQuiescent, observeDispose } from "@zeta-agent/framework";
import { createBackendKeyEvent, createTui, type BackendEvent, type RendererBackend } from "./backend";

test("真实 createTui.destroy：监听器退订无残留，destroy 恰好一次", async () => {
  const listeners = new Set<(event: BackendEvent) => void>();
  let destroyCalls = 0;
  let destroyed = false;
  const backend: RendererBackend = {
    render: () => {
      if (destroyed) throw new Error("BACKEND_DESTROYED");
      return { snapshot: "" };
    },
    mount: () => {
      if (destroyed) throw new Error("BACKEND_DESTROYED");
    },
    input: (key) => {
      if (destroyed) throw new Error("BACKEND_DESTROYED");
      for (const listener of [...listeners]) listener({ type: "key", key });
      return listeners.size > 0;
    },
    event: (listener) => {
      if (destroyed) throw new Error("BACKEND_DESTROYED");
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    resize: () => {},
    clipboard: { copy: () => {} },
    testRender: async () => ({
      renderOnce: async () => {},
      captureCharFrame: () => "",
      destroy: () => {},
    }),
    destroy: () => {
      destroyCalls += 1;
      destroyed = true;
      listeners.clear();
    },
  };
  const tui = createTui({ backend });
  let seen = 0;
  const off = observeDispose(tui.event(() => {
    seen += 1;
  }));
  tui.mount({ width: 20, height: 6, screenMode: "alternate-screen", useKittyKeyboard: true });
  expect(tui.input(createBackendKeyEvent({ name: "a" }))).toBe(true);
  expect(seen).toBe(1);

  off.invokeOnce();
  const baseline = { seen };
  tui.input(createBackendKeyEvent({ name: "b" }));
  const after = await assertNoResidue(baseline, () => ({ seen }), ["seen"], { timeoutMs: 20 });
  expect(after.seen).toBe(1);

  const disposal = observeDispose(tui.destroy);
  disposal.invokeOnce();
  expect(destroyCalls).toBe(1);
  const report = await assertQuiescent(
    () => ({ destroyCalls, listeners: listeners.size }),
    { destroyCalls: 1, listeners: 0 },
    { timeoutMs: 50 }
  );
  expect(report.samples.length).toBeGreaterThan(0);
  expect(() => tui.mount({ width: 20, height: 6 })).toThrow("BACKEND_DESTROYED");
});
