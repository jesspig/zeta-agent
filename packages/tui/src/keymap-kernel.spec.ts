import { describe, expect, test } from "bun:test";
import { createTestKeymapHarness } from "./__fixtures__/keymap-test-host";
import { KeymapConfigError } from "./keymap-config";
import { createKeymapKernel, type KeymapKernel } from "./keymap-kernel";

function setup(config: Parameters<typeof createKeymapKernel>[0]["config"] = {}): {
  harness: ReturnType<typeof createTestKeymapHarness>;
  kernel: KeymapKernel;
  cleanup(): void;
} {
  const harness = createTestKeymapHarness();
  const kernel = createKeymapKernel({
    keymap: harness.keymap,
    config: { leader: "ctrl+x", leaderTimeoutMs: 40, ...config },
  });
  return {
    harness,
    kernel,
    cleanup() {
      kernel.dispose();
      harness.cleanup();
    },
  };
}

describe("键位内核集成", () => {
  test("配置绑定经命令注册表分发，leader 待定与超时生效", async () => {
    const context = setup({ bindings: { "app.exit": ["leader+q", "ctrl+d"] } });
    try {
      const runs: string[] = [];
      context.kernel.registerCommands([
        { id: "app.exit", title: "退出", run: () => { runs.push("app.exit"); return true; } },
      ]);
      context.kernel.applyConfig();
      context.harness.host.press("x", { ctrl: true });
      expect(context.kernel.pending()?.keys).toEqual(["ctrl+x"]);
      context.harness.host.press("q");
      expect(runs).toEqual(["app.exit"]);
      context.harness.host.press("x", { ctrl: true });
      await Bun.sleep(100);
      expect(context.kernel.pending()).toBeNull();
    } finally {
      context.cleanup();
    }
  });

  test("自定义 leader 与快捷键格式化来自同一份绑定", () => {
    const context = setup({ leader: "ctrl+a", bindings: { "probe.run": ["leader+p", "ctrl+k"] } });
    try {
      let runs = 0;
      context.kernel.registerCommands([
        { id: "probe.run", title: "探针", group: "测试", run: () => { runs += 1; return true; } },
      ]);
      context.kernel.applyConfig();
      expect(context.kernel.shortcuts("probe.run")).toEqual(["ctrl+a p", "ctrl+k"]);
      context.harness.host.press("a", { ctrl: true });
      expect(context.kernel.pending()?.keys).toEqual(["ctrl+a"]);
      context.harness.host.press("p");
      expect(runs).toBe(1);
    } finally {
      context.cleanup();
    }
  });

  test("模式压栈改变层可达性，弹出后恢复", () => {
    const context = setup({ bindings: {} });
    try {
      const runs: string[] = [];
      context.kernel.registerCommands([
        { id: "base.cmd", title: "基础", run: () => { runs.push("base"); return true; } },
        { id: "dialog.cmd", title: "对话框", run: () => { runs.push("dialog"); return true; } },
      ]);
      context.kernel.registerLayer({
        id: "base.layer",
        mode: "base",
        commands: [{ id: "base.cmd", run: () => { runs.push("base"); return true; } }],
        bindings: [{ key: "b", cmd: "base.cmd" }],
      });
      context.kernel.registerLayer({
        id: "dialog.layer",
        mode: "dialog",
        commands: [{ id: "dialog.cmd", run: () => { runs.push("dialog"); return true; } }],
        bindings: [{ key: "d", cmd: "dialog.cmd" }],
      });
      context.harness.host.press("b");
      context.harness.host.press("d");
      expect(runs).toEqual(["base"]);
      const pop = context.kernel.pushMode("dialog");
      context.harness.host.press("b");
      context.harness.host.press("d");
      expect(runs).toEqual(["base", "dialog"]);
      pop();
      context.harness.host.press("d");
      expect(runs).toEqual(["base", "dialog"]);
    } finally {
      context.cleanup();
    }
  });

  test("模式矩阵：每个上下文解析到自己的命令，弹出后回到上一层", () => {
    const context = setup({ bindings: {} });
    try {
      const runs: string[] = [];
      const modes = ["base", "dialog", "menu", "prompt", "completion", "find", "form", "question"];
      for (const mode of modes) {
        context.kernel.registerLayer({
          id: `layer:${mode}`,
          mode,
          commands: [{ id: `${mode}.cmd`, run: () => { runs.push(mode); return true; } }],
          bindings: [{ key: "k", cmd: `${mode}.cmd` }],
        });
      }
      context.harness.host.press("k");
      for (const mode of modes.slice(1)) {
        const pop = context.kernel.pushMode(mode);
        context.harness.host.press("k");
        pop();
      }
      expect(runs).toEqual(modes);

      const popDialog = context.kernel.pushMode("dialog");
      const popMenu = context.kernel.pushMode("menu");
      context.harness.host.press("k");
      popMenu();
      context.harness.host.press("k");
      popDialog();
      context.harness.host.press("k");
      expect(runs.slice(modes.length)).toEqual(["menu", "dialog", "base"]);
    } finally {
      context.cleanup();
    }
  });

  test("焦点作用域决定层的可达性", () => {
    const context = setup({ bindings: {} });
    try {
      let runs = 0;
      context.kernel.registerCommands([{ id: "editor.cmd", title: "编辑", run: () => { runs += 1; return true; } }]);
      context.kernel.registerLayer({
        id: "editor.layer",
        focus: "editor",
        commands: [{ id: "editor.cmd", run: () => { runs += 1; return true; } }],
        bindings: [{ key: "e", cmd: "editor.cmd" }],
      });
      context.harness.host.press("e");
      expect(runs).toBe(0);
      const popEditor = context.kernel.pushScope({ id: "editor" });
      context.harness.host.press("e");
      expect(runs).toBe(1);
      const popDialog = context.kernel.pushScope({ id: "dialog" });
      context.harness.host.press("e");
      expect(runs).toBe(1);
      popDialog();
      context.harness.host.press("e");
      expect(runs).toBe(2);
      popEditor();
    } finally {
      context.cleanup();
    }
  });

  test("托管输入随焦点与模态切换", () => {
    const context = setup({ bindings: {} });
    try {
      context.kernel.setFocus("multiline");
      expect(context.kernel.focus.isManaged()).toBe(true);
      const modal = context.kernel.pushModal({ id: "dialog" });
      expect(context.kernel.focus.isManaged()).toBe(false);
      modal();
      expect(context.kernel.focus.isManaged()).toBe(true);
      context.kernel.setFocus("single-line");
      expect(context.kernel.focus.isManaged()).toBe(false);
    } finally {
      context.cleanup();
    }
  });

  test("dispatch 未知命令返回 false；卸载后按键不再执行", () => {
    const context = setup({ bindings: { "probe.run": "p" } });
    try {
      let runs = 0;
      context.kernel.registerCommands([{ id: "probe.run", title: "探针", run: () => { runs += 1; return true; } }]);
      context.kernel.applyConfig();
      expect(context.kernel.dispatch("missing.command")).toBe(false);
      context.harness.host.press("p");
      expect(runs).toBe(1);
      context.kernel.dispose();
      context.harness.host.press("p");
      expect(runs).toBe(1);
    } finally {
      context.harness.cleanup();
    }
  });

  test("非法配置在内核创建时失败关闭", () => {
    const harness = createTestKeymapHarness();
    try {
      expect(() =>
        createKeymapKernel({ keymap: harness.keymap, config: { bindings: { probe: "ctrl+not-a-key" } } }),
      ).toThrow(KeymapConfigError);
    } finally {
      harness.cleanup();
    }
  });
});
