import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";
import type { KeymapConfig } from "./keymap-config";

/**
 * 键位配置运行时验收（AC-14）：leader、覆盖、禁用与多键序列在真实内核接线中生效，
 * 未知键名与未知命令在启动期失败关闭。
 */
interface MountOptions {
  readonly keymapConfig?: KeymapConfig;
  readonly onExit?: () => void;
}

function mount(options: MountOptions = {}) {
  return testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        keymapConfig={options.keymapConfig}
        onPush={() => {}}
        onExit={() => options.onExit?.()}
      />
    ),
    { width: 80, height: 24, exitOnCtrlC: false },
  );
}

const ESCAPE = "\x1b";

test("覆盖：用户改键后新键生效、旧键失效", async () => {
  let exited = 0;
  const setup = await mount({ keymapConfig: { bindings: { "app.exit": "f2" } }, onExit: () => { exited += 1; } });
  try {
    setup.mockInput.pressKey("d" as never, { ctrl: true } as never);
    await setup.renderOnce();
    expect(exited).toBe(0);
    setup.mockInput.pressKey("F2" as never, {} as never);
    await setup.waitForFrame(() => exited === 1);
    expect(exited).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("禁用：false 关闭默认绑定", async () => {
  let exited = 0;
  const setup = await mount({ keymapConfig: { bindings: { "app.exit": false } }, onExit: () => { exited += 1; } });
  try {
    setup.mockInput.pressKey("d" as never, { ctrl: true } as never);
    await setup.renderOnce();
    expect(exited).toBe(0);
  } finally {
    setup.renderer.destroy();
  }
});

test("多键序列：ctrl+k 后按 p 触发命令", async () => {
  const setup = await mount({ keymapConfig: { bindings: { "palette.show": "ctrl+k p" } } });
  try {
    setup.mockInput.pressKey("k" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("p" as never, {} as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
  } finally {
    setup.renderer.destroy();
  }
});

test("leader 覆盖：新 leader 生效、旧 leader 不再进入待定", async () => {
  const setup = await mount({ keymapConfig: { leader: "ctrl+a" } });
  try {
    setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("h" as never, {} as never);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("快捷键");
    setup.mockInput.pressKey("a" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("h" as never, {} as never);
    await setup.waitForFrame((frame) => frame.includes("快捷键"));
  } finally {
    setup.renderer.destroy();
  }
});

test("未知键名在启动期失败关闭", async () => {
  await expect(mount({ keymapConfig: { bindings: { "app.exit": "banana+q" } } })).rejects.toThrow(/INVALID_BINDING/);
});

test("未知命令名在启动期失败关闭", async () => {
  await expect(mount({ keymapConfig: { bindings: { "no.such.command": "f2" } } })).rejects.toThrow(/INVALID_BINDING/);
});