import { describe, expect, test } from "bun:test";
import { createTestKeymapHarness } from "./__fixtures__/keymap-test-host";
import { installKeymapAddons } from "./keymap-addons";
import { createFocusScopeStack } from "./keymap-focus";
import { createLayerRegistry, KeymapLayerConflictError } from "./keymap-layers";
import { createModeStack } from "./keymap-modes";

function setup() {
  const harness = createTestKeymapHarness();
  const offAddons = installKeymapAddons(harness.keymap);
  const modes = createModeStack();
  const scopes = createFocusScopeStack();
  const layers = createLayerRegistry({ keymap: harness.keymap, modes, scopes });
  return {
    ...harness,
    modes,
    scopes,
    layers,
    cleanup() {
      offAddons();
      harness.cleanup();
    },
  };
}

describe("T-16 层注册与优先级", () => {
  test("注册层后按键执行命令，逆注册后不再执行", () => {
    const context = setup();
    try {
      let runs = 0;
      const dispose = context.layers.registerLayer({
        id: "base",
        commands: [{ id: "probe.run", run: () => { runs += 1; return true; } }],
        bindings: [{ key: "k", cmd: "probe.run" }],
      });
      context.host.press("k");
      expect(runs).toBe(1);
      dispose();
      context.host.press("k");
      expect(runs).toBe(1);
      expect(context.layers.has("base")).toBe(false);
    } finally {
      context.cleanup();
    }
  });

  test("优先级高的层先解析；同优先级时后注册的层优先", () => {
    const context = setup();
    try {
      const order: string[] = [];
      context.layers.registerLayer({
        id: "low",
        priority: 0,
        commands: [{ id: "low.run", run: () => { order.push("low"); return true; } }],
        bindings: [{ key: "p", cmd: "low.run" }],
      });
      context.layers.registerLayer({
        id: "high",
        priority: 10,
        commands: [{ id: "high.run", run: () => { order.push("high"); return true; } }],
        bindings: [{ key: "p", cmd: "high.run" }],
      });
      context.host.press("p");
      expect(order).toEqual(["high"]);

      const disposeNewer = context.layers.registerLayer({
        id: "newer",
        priority: 10,
        commands: [{ id: "newer.run", run: () => { order.push("newer"); return true; } }],
        bindings: [{ key: "p", cmd: "newer.run" }],
      });
      context.host.press("p");
      expect(order).toEqual(["high", "newer"]);
      disposeNewer();
      context.host.press("p");
      expect(order).toEqual(["high", "newer", "high"]);
    } finally {
      context.cleanup();
    }
  });

  test("模式门：非当前模式层不可达，全局层绕过模式限制", () => {
    const context = setup();
    try {
      const runs: string[] = [];
      context.layers.registerLayer({
        id: "editor",
        mode: "base",
        commands: [{ id: "editor.run", run: () => { runs.push("editor"); return true; } }],
        bindings: [{ key: "e", cmd: "editor.run" }],
      });
      context.layers.registerLayer({
        id: "dialog",
        mode: "dialog",
        commands: [{ id: "dialog.run", run: () => { runs.push("dialog"); return true; } }],
        bindings: [{ key: "e", cmd: "dialog.run" }],
      });
      context.layers.registerLayer({
        id: "global",
        global: true,
        commands: [{ id: "global.run", run: () => { runs.push("global"); return true; } }],
        bindings: [{ key: "g", cmd: "global.run" }],
      });
      context.host.press("e");
      expect(runs).toEqual(["editor"]);
      const pop = context.modes.push("dialog");
      context.host.press("e");
      expect(runs).toEqual(["editor", "dialog"]);
      context.host.press("g");
      expect(runs).toEqual(["editor", "dialog", "global"]);
      pop();
      context.host.press("e");
      expect(runs).toEqual(["editor", "dialog", "global", "editor"]);
    } finally {
      context.cleanup();
    }
  });

  test("启用条件与焦点目标共同决定层是否可达", () => {
    const context = setup();
    try {
      const runs: string[] = [];
      let enabled = false;
      context.layers.registerLayer({
        id: "focused",
        focus: "editor",
        enabled: () => enabled,
        commands: [{ id: "focused.run", run: () => { runs.push("focused"); return true; } }],
        bindings: [{ key: "f", cmd: "focused.run" }],
      });
      context.host.press("f");
      expect(runs).toEqual([]);
      const popScope = context.scopes.pushScope({ id: "editor" });
      context.host.press("f");
      expect(runs).toEqual([]);
      enabled = true;
      context.host.press("f");
      expect(runs).toEqual(["focused"]);
      const popDialog = context.scopes.pushScope({ id: "dialog" });
      context.host.press("f");
      expect(runs).toEqual(["focused"]);
      popDialog();
      context.host.press("f");
      expect(runs).toEqual(["focused", "focused"]);
      popScope();
    } finally {
      context.cleanup();
    }
  });

  test("同层同键冲突报错，重复层 id 报错", () => {
    const context = setup();
    try {
      expect(() =>
        context.layers.registerLayer({
          id: "conflict",
          commands: [
            { id: "a", run: () => true },
            { id: "b", run: () => true },
          ],
          bindings: [
            { key: "z", cmd: "a" },
            { key: "z", cmd: "b" },
          ],
        }),
      ).toThrow(/KEYMAP_CONFLICT/);
      context.layers.registerLayer({ id: "unique", commands: [{ id: "c", run: () => true }] });
      expect(() => context.layers.registerLayer({ id: "unique" })).toThrow(KeymapLayerConflictError);
    } finally {
      context.cleanup();
    }
  });

  test("并发卸载按任意顺序进行都不残留", () => {
    const context = setup();
    try {
      const first = context.layers.registerLayer({ id: "first" });
      const second = context.layers.registerLayer({ id: "second" });
      first();
      first();
      second();
      expect(context.layers.layers()).toHaveLength(0);
    } finally {
      context.cleanup();
    }
  });

  test("数组与逗号分隔的键展开为多条绑定", () => {
    const context = setup();
    try {
      let runs = 0;
      context.layers.registerLayer({
        id: "multi",
        commands: [{ id: "multi.run", run: () => { runs += 1; return true; } }],
        bindings: [{ key: ["a", "b,c"], cmd: "multi.run" }],
      });
      for (const key of ["a", "b", "c"]) context.host.press(key);
      expect(runs).toBe(3);
      expect(context.layers.get("multi")?.bindingKeys).toEqual(["a", "b", "c"]);
    } finally {
      context.cleanup();
    }
  });

  test("绑定选项 preventDefault 与 fallthrough 传递给键位实例", () => {
    const context = setup();
    try {
      const runs: string[] = [];
      context.layers.registerLayer({
        id: "high",
        priority: 5,
        commands: [{ id: "high.run", run: () => { runs.push("high"); return true; } }],
        bindings: [{ key: "t", cmd: "high.run", fallthrough: true, preventDefault: false }],
      });
      context.layers.registerLayer({
        id: "low",
        priority: 1,
        commands: [{ id: "low.run", run: () => { runs.push("low"); return true; } }],
        bindings: [{ key: "t", cmd: "low.run" }],
      });
      const event = context.host.press("t");
      expect(runs).toEqual(["high", "low"]);
      expect(event.defaultPrevented).toBe(true);
    } finally {
      context.cleanup();
    }
  });
});
