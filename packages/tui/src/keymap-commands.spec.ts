import { describe, expect, test } from "bun:test";
import { createTestKeymapHarness } from "./__fixtures__/keymap-test-host";
import { installKeymapAddons } from "./keymap-addons";
import { createKeymapCommandRegistry, CommandConflictError } from "./keymap-commands";
import { createFocusScopeStack } from "./keymap-focus";
import { createLayerRegistry } from "./keymap-layers";
import { createModeStack } from "./keymap-modes";

function setup() {
  const harness = createTestKeymapHarness();
  const offAddons = installKeymapAddons(harness.keymap);
  const modes = createModeStack();
  const scopes = createFocusScopeStack();
  const layers = createLayerRegistry({ keymap: harness.keymap, modes, scopes });
  const commands = createKeymapCommandRegistry({ keymap: harness.keymap, layers });
  const disposers: Array<() => void> = [];
  return {
    ...harness,
    modes,
    scopes,
    layers,
    commands,
    track<T extends () => void>(dispose: T): T {
      disposers.push(dispose);
      return dispose;
    },
    cleanup() {
      for (const dispose of disposers.reverse()) dispose();
      offAddons();
      harness.cleanup();
    },
  };
}

describe("T-18 命令注册表", () => {
  test("注册、查询与可达性来自同一份元数据", () => {
    const context = setup();
    try {
      const dispose = context.track(context.commands.registerCommands([
        { id: "app.exit", title: "退出", group: "应用", run: () => true },
      ]));
      expect(context.commands.resolve("app.exit")?.title).toBe("退出");
      expect(context.commands.has("app.exit")).toBe(true);
      expect(context.commands.reachable().map((command) => command.id)).toEqual(["app.exit"]);
      dispose();
      expect(context.commands.resolve("app.exit")).toBeUndefined();
      expect(context.commands.reachable()).toHaveLength(0);
    } finally {
      context.cleanup();
    }
  });

  test("重复 id 显式报错（同一批次与跨批次）", () => {
    const context = setup();
    try {
      expect(() => context.commands.registerCommands([
        { id: "dup", title: "一", run: () => true },
        { id: "dup", title: "二", run: () => true },
      ])).toThrow(CommandConflictError);
      context.track(context.commands.registerCommands([{ id: "dup", title: "一", run: () => true }]));
      expect(() => context.commands.registerCommands([{ id: "dup", title: "二", run: () => true }])).toThrow(/KEYMAP_CONFLICT/);
    } finally {
      context.cleanup();
    }
  });

  test("dispatch 执行命令并传递输入；未知命令返回 false 并记录", async () => {
    const context = setup();
    try {
      const received: Array<string | undefined> = [];
      context.track(context.commands.registerCommands([
        { id: "echo", title: "回显", run: (input) => { received.push(input); return true; } },
      ]));
      expect(await context.commands.dispatch("echo", "hello")).toBe(true);
      expect(received).toEqual(["hello"]);
      expect(await context.commands.dispatch("missing.command")).toBe(false);
      expect(context.commands.unknown()).toEqual(["missing.command"]);
    } finally {
      context.cleanup();
    }
  });

  test("禁用命令不可达且不执行", () => {
    const context = setup();
    try {
      let enabled = false;
      let runs = 0;
      context.track(context.commands.registerCommands([
        { id: "gated", title: "门控", enabled: () => enabled, run: () => { runs += 1; return true; } },
      ]));
      expect(context.commands.reachable()).toHaveLength(0);
      expect(context.commands.dispatch("gated")).toBe(false);
      expect(runs).toBe(0);
      enabled = true;
      expect(context.commands.dispatch("gated")).toBe(true);
      expect(runs).toBe(1);
    } finally {
      context.cleanup();
    }
  });

  test("模式门影响可达性与分发", () => {
    const context = setup();
    try {
      context.track(context.commands.registerCommands([{ id: "base.cmd", title: "基础", run: () => true }]));
      const pop = context.modes.push("dialog");
      expect(context.commands.reachable()).toHaveLength(0);
      expect(context.commands.dispatch("base.cmd")).toBe(false);
      pop();
      expect(context.commands.dispatch("base.cmd")).toBe(true);
    } finally {
      context.cleanup();
    }
  });

  test("异步命令返回 Promise，await 后得到结果", async () => {
    const context = setup();
    try {
      context.track(context.commands.registerCommands([
        { id: "async.ok", title: "异步", run: async () => { await Promise.resolve(); return true; } },
        { id: "async.no", title: "异步拒绝", run: async () => { await Promise.resolve(); return false; } },
      ]));
      expect(await context.commands.dispatch("async.ok")).toBe(true);
      expect(await context.commands.dispatch("async.no")).toBe(false);
    } finally {
      context.cleanup();
    }
  });

  test("shortcuts 从绑定来源格式化：顺序、多绑定与显示别名", () => {
    const context = setup();
    try {
      context.track(context.commands.registerCommands([{ id: "probe.cmd", title: "探针", run: () => true }]));
      const disposeLayer = context.track(context.layers.registerLayer({
        id: "probe.layer",
        commands: [{ id: "probe.cmd", run: () => true }],
        bindings: [
          { key: "ctrl+shift+a", cmd: "probe.cmd" },
          { key: "up", cmd: "probe.cmd" },
          { key: "pageup", cmd: "probe.cmd" },
          { key: "meta+delete", cmd: "probe.cmd" },
          { key: "ctrl+xm", cmd: "probe.cmd" },
        ],
      }));
      expect(context.commands.shortcuts("probe.cmd")).toEqual([
        "ctrl+shift+a",
        "↑",
        "pgup",
        "alt+del",
        "ctrl+x m",
      ]);
      disposeLayer();
      expect(context.commands.shortcuts("probe.cmd")).toEqual([]);
    } finally {
      context.cleanup();
    }
  });

  test("entries 暴露面板、斜杠元数据与可达状态", () => {
    const context = setup();
    try {
      context.track(context.commands.registerCommands([
        {
          id: "models.open",
          title: "选择模型",
          group: "模型",
          panel: true,
          slash: { name: "models", aliases: ["model"], arguments: "[name]" },
          run: () => true,
        },
        { id: "hidden.cmd", title: "隐藏", panel: false, run: () => true },
      ]));
      const entries = context.commands.entries();
      const models = entries.find((entry) => entry.descriptor.id === "models.open");
      expect(models?.reachable).toBe(true);
      expect(models?.descriptor.slash).toEqual({ name: "models", aliases: ["model"], arguments: "[name]" });
      expect(entries.find((entry) => entry.descriptor.id === "hidden.cmd")?.descriptor.panel).toBe(false);
    } finally {
      context.cleanup();
    }
  });
});