import { describe, expect, test } from "bun:test";
import { createTestKeymapHarness } from "../__fixtures__/keymap-test-host";
import { createKeymapKernel, type KeymapKernel } from "../keymap-kernel";
import {
  DIALOG_COMMAND_IDS,
  createDialogCommandDescriptors,
  createDialogKeymapLayer,
  dialogBindings,
  dialogCommandIds,
  dialogShortcut,
  dialogShortcuts,
} from "./dialog-keymap";

function setup(): { harness: ReturnType<typeof createTestKeymapHarness>; kernel: KeymapKernel; cleanup(): void } {
  const harness = createTestKeymapHarness();
  const kernel = createKeymapKernel({ keymap: harness.keymap, config: { leader: "ctrl+x", leaderTimeoutMs: 40, bindings: {} } });
  return {
    harness,
    kernel,
    cleanup() {
      kernel.dispose();
      harness.cleanup();
    },
  };
}

describe("对话框键位登记", () => {
  test("同一命令的多个绑定按顺序去重格式化", () => {
    expect(dialogShortcuts(DIALOG_COMMAND_IDS.listDown)).toEqual(["↓"]);
    expect(dialogShortcuts(DIALOG_COMMAND_IDS.listPageDown)).toEqual(["PgDn"]);
    expect(dialogShortcut(DIALOG_COMMAND_IDS.selectSubmit)).toBe("Enter");
    expect(dialogShortcut("unknown.command")).toBe("");
    expect(dialogBindings("permission").map((binding) => binding.key)).toEqual(["ctrl+f"]);
  });

  test("命令 id 唯一且层定义只登记提供的处理器", () => {
    const ids = dialogCommandIds();
    expect(new Set(ids).size).toBe(ids.length);
    const layer = createDialogKeymapLayer("integration", {
      [DIALOG_COMMAND_IDS.integrationRename]: () => {},
      [DIALOG_COMMAND_IDS.integrationCopy]: () => {},
    });
    expect(layer.id).toBe("dialog:integration");
    expect(layer.mode).toBe("dialog");
    expect(layer.bindings?.map((binding) => binding.cmd)).toEqual([
      DIALOG_COMMAND_IDS.integrationRename,
      DIALOG_COMMAND_IDS.integrationCopy,
    ]);
    expect(layer.commands?.map((command) => command.id)).toEqual([
      DIALOG_COMMAND_IDS.integrationRename,
      DIALOG_COMMAND_IDS.integrationCopy,
    ]);
  });

  test("层接入真实键位内核：模式压栈后按键分发到命令", () => {
    const context = setup();
    try {
      const runs: string[] = [];
      context.kernel.registerLayer(
        createDialogKeymapLayer("dialog", {
          [DIALOG_COMMAND_IDS.listDown]: () => { runs.push("down"); return true; },
          [DIALOG_COMMAND_IDS.selectSubmit]: () => { runs.push("submit"); return true; },
        }),
      );
      const pop = context.kernel.pushMode("dialog");
      context.harness.host.press("down");
      context.harness.host.press("n", { ctrl: true });
      context.harness.host.press("return");
      expect(runs).toEqual(["down", "down", "submit"]);
      pop();
      context.harness.host.press("down");
      expect(runs).toEqual(["down", "down", "submit"]);
    } finally {
      context.cleanup();
    }
  });

  test("权限全屏绑定只在权限层启用时到达", () => {
    const context = setup();
    try {
      const runs: string[] = [];
      let active = false;
      context.kernel.registerLayer(
        createDialogKeymapLayer(
          "permission",
          { [DIALOG_COMMAND_IDS.permissionFullscreen]: () => { runs.push("fullscreen"); return true; } },
          { active: () => active },
        ),
      );
      const pop = context.kernel.pushMode("dialog");
      context.harness.host.press("f", { ctrl: true });
      expect(runs).toEqual([]);
      active = true;
      context.harness.host.press("f", { ctrl: true });
      expect(runs).toEqual(["fullscreen"]);
      pop();
    } finally {
      context.cleanup();
    }
  });

  test("命令描述可交给命令注册表并分发", () => {
    const context = setup();
    try {
      const runs: string[] = [];
      const descriptors = createDialogCommandDescriptors((id) => { runs.push(id); return true; });
      expect(descriptors.length).toBe(dialogCommandIds().length);
      expect(new Set(descriptors.map((descriptor) => descriptor.id)).size).toBe(descriptors.length);
      context.kernel.registerCommands(descriptors);
      expect(context.kernel.dispatch(DIALOG_COMMAND_IDS.close)).toBe(true);
      expect(runs).toEqual([DIALOG_COMMAND_IDS.close]);
      expect(context.kernel.dispatch("missing.command")).toBe(false);
    } finally {
      context.cleanup();
    }
  });
});
