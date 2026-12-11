import { describe, expect, test } from "bun:test";
import { createTestKeymapHarness } from "./__fixtures__/keymap-test-host";
import { installKeymapAddons } from "./keymap-addons";
import { createLayerRegistry } from "./keymap-layers";
import { createModeStack } from "./keymap-modes";
import { createSequenceController } from "./keymap-sequences";

interface SetupOptions {
  readonly leader?: string | null;
  readonly leaderTimeoutMs?: number;
}

function setup(options: SetupOptions = {}) {
  const harness = createTestKeymapHarness();
  const offAddons = installKeymapAddons(harness.keymap);
  const modes = createModeStack();
  const sequences = createSequenceController({
    keymap: harness.keymap,
    leader: options.leader === undefined ? undefined : options.leader,
    leaderTimeoutMs: options.leaderTimeoutMs ?? 2000,
  });
  const layers = createLayerRegistry({
    keymap: harness.keymap,
    modes,
    leaderEnabled: () => sequences.leader !== null,
  });
  const layerDisposers: Array<() => void> = [];
  return {
    ...harness,
    modes,
    sequences,
    layers,
    track(dispose: () => void) {
      layerDisposers.push(dispose);
      return dispose;
    },
    cleanup() {
      for (const dispose of layerDisposers.reverse()) dispose();
      sequences.dispose();
      offAddons();
      harness.cleanup();
    },
  };
}

function registerProbe(
  context: ReturnType<typeof setup>,
  bindings: readonly { key: string | string[]; cmd: string }[],
  runs: Map<string, number>,
) {
  const ids = [...new Set(bindings.map((binding) => binding.cmd))];
  context.track(context.layers.registerLayer({
    id: "probe",
    commands: ids.map((id) => ({ id, run: () => { runs.set(id, (runs.get(id) ?? 0) + 1); return true; } })),
    bindings: bindings.map((binding) => ({ key: binding.key, cmd: binding.cmd })),
  }));
}

describe("T-17 leader 与多键序列", () => {
  test("默认 leader 为 ctrl+x，第二键命中命令后清空待定", () => {
    const context = setup();
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+m", cmd: "model.list" }], runs);
      context.host.press("x", { ctrl: true });
      expect(context.sequences.pending()?.keys).toEqual(["ctrl+x"]);
      context.host.press("m");
      expect(runs.get("model.list")).toBe(1);
      expect(context.sequences.isPending()).toBe(false);
    } finally {
      context.cleanup();
    }
  });

  test("leader 可配置：新 leader 生效，旧键按普通键处理", () => {
    const context = setup({ leader: "ctrl+a" });
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+m", cmd: "model.list" }], runs);
      context.host.press("x", { ctrl: true });
      expect(context.sequences.pending()).toBeNull();
      context.host.press("a", { ctrl: true });
      expect(context.sequences.pending()?.keys).toEqual(["ctrl+a"]);
      context.host.press("m");
      expect(runs.get("model.list")).toBe(1);
    } finally {
      context.cleanup();
    }
  });

  test("禁用 leader 时含 leader 的序列不可达，leader 键本身无待定", () => {
    const context = setup({ leader: null });
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+m", cmd: "model.list" }], runs);
      context.host.press("x", { ctrl: true });
      expect(context.sequences.pending()).toBeNull();
      context.host.press("m");
      expect(runs.get("model.list")).toBeUndefined();
    } finally {
      context.cleanup();
    }
  });

  test("leader 序列超时后清空待定，下一键按全新输入处理", async () => {
    const context = setup({ leaderTimeoutMs: 40 });
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+m", cmd: "model.list" }], runs);
      context.host.press("x", { ctrl: true });
      await Bun.sleep(100);
      expect(context.sequences.pending()).toBeNull();
      context.host.press("m");
      expect(runs.get("model.list")).toBeUndefined();
    } finally {
      context.cleanup();
    }
  });

  test("每按一个键重新计时", async () => {
    const context = setup({ leaderTimeoutMs: 50 });
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+q q", cmd: "app.quit" }], runs);
      context.host.press("x", { ctrl: true });
      await Bun.sleep(30);
      context.host.press("q");
      expect(context.sequences.isPending()).toBe(true);
      await Bun.sleep(30);
      context.host.press("q");
      expect(runs.get("app.quit")).toBe(1);
    } finally {
      context.cleanup();
    }
  });

  test("Esc 清空待定序列，退格弹出最后一个待定键", () => {
    const context = setup();
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "g g", cmd: "jump.top" }, { key: "leader+m", cmd: "model.list" }], runs);
      context.host.press("g");
      context.host.press("backspace");
      expect(context.sequences.isPending()).toBe(false);
      context.host.press("g");
      context.host.press("g");
      expect(runs.get("jump.top")).toBe(1);

      context.host.press("x", { ctrl: true });
      context.host.press("escape");
      expect(context.sequences.isPending()).toBe(false);
      context.host.press("m");
      expect(runs.get("model.list")).toBeUndefined();
    } finally {
      context.cleanup();
    }
  });

  test("序列未命中时整个序列被消费，最后一个键不落字", () => {
    const context = setup();
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "g g", cmd: "jump.top" }], runs);
      context.host.press("g");
      const miss = context.host.press("z");
      expect(miss.defaultPrevented).toBe(true);
      expect(context.sequences.isPending()).toBe(false);
      expect(runs.size).toBe(0);
    } finally {
      context.cleanup();
    }
  });

  test("非 leader 多键序列不参与超时", async () => {
    const context = setup({ leaderTimeoutMs: 30 });
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "g g", cmd: "jump.top" }], runs);
      context.host.press("g");
      await Bun.sleep(80);
      expect(context.sequences.isPending()).toBe(true);
      context.host.press("g");
      expect(runs.get("jump.top")).toBe(1);
    } finally {
      context.cleanup();
    }
  });

  test("完整匹配同时是更长前缀时等待更长序列（非 leader）", () => {
    const context = setup();
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "g", cmd: "short" }, { key: "g g", cmd: "long" }], runs);
      context.host.press("g");
      expect(runs.get("short")).toBeUndefined();
      expect(context.sequences.isPending()).toBe(true);
      context.host.press("g");
      expect(runs.get("long")).toBe(1);
      expect(runs.get("short")).toBeUndefined();
    } finally {
      context.cleanup();
    }
  });

  test("leader 序列的完整匹配在超时后收束为精确命令", async () => {
    const context = setup({ leaderTimeoutMs: 40 });
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+q", cmd: "short" }, { key: "leader+q q", cmd: "long" }], runs);
      context.host.press("x", { ctrl: true });
      context.host.press("q");
      expect(runs.get("short")).toBeUndefined();
      await Bun.sleep(100);
      expect(runs.get("short")).toBe(1);
      expect(context.sequences.isPending()).toBe(false);
    } finally {
      context.cleanup();
    }
  });

  test("逗号分隔与数组多绑定都展开为替代序列", () => {
    const context = setup();
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "a,,b", cmd: "multi" }, { key: ["c", "d"], cmd: "multi" }], runs);
      for (const key of ["a", "b", "c", "d"]) context.host.press(key);
      expect(runs.get("multi")).toBe(4);
    } finally {
      context.cleanup();
    }
  });

  test("待定提示列出后续键与命令 id", () => {
    const context = setup();
    try {
      const runs = new Map<string, number>();
      registerProbe(context, [{ key: "leader+m", cmd: "model.list" }, { key: "leader+t", cmd: "theme.switch" }], runs);
      context.host.press("x", { ctrl: true });
      const pending = context.sequences.pending();
      expect(pending?.keys).toEqual(["ctrl+x"]);
      expect(pending?.hints.map((hint) => hint.key).sort()).toEqual(["m", "t"]);
      expect(pending?.hints.find((hint) => hint.key === "m")?.commandId).toBe("model.list");
    } finally {
      context.cleanup();
    }
  });
});