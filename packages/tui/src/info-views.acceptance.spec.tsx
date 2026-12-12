import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

/**
 * 信息视图验收（AC-03/AC-12）：/status 与 /debug 打开真实信息对话框，
 * Esc 与回车都能关闭，打开期间输入区暂停。
 */
function mount(options: { readonly telemetry?: import("./telemetry-types").AgentUsageTelemetry } = {}) {
  return testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        cwd="C:/work/demo"
        model="alpha"
        telemetry={options.telemetry}
        onPush={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 90, height: 26, exitOnCtrlC: false },
  );
}

test("/status 打开服务状态并显示真实字段，Esc 关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.typeText("/status");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("服务状态") && frame.includes("C:/work/demo"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("模型：");
    expect(frame).toContain("alpha");
    await setup.mockInput.pressKeys(["\u001b"], 30);
    await setup.waitForFrame((frame) => !frame.includes("服务状态"));
  } finally {
    setup.renderer.destroy();
  }
});

test("/debug 打开调试信息并显示内核字段，回车关闭", async () => {
  const setup = await mount();
  try {
    setup.mockInput.typeText("/debug");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("调试信息") && frame.includes("键位层："));
    expect(setup.captureCharFrame()).toContain("已注册命令：");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => !frame.includes("调试信息"));
  } finally {
    setup.renderer.destroy();
  }
});

test("信息视图关闭后输入区恢复接收输入", async () => {
  const setup = await mount();
  try {
    setup.mockInput.typeText("/status");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("服务状态"));
    await setup.mockInput.pressKeys(["\u001b"], 30);
    await setup.waitForFrame((frame) => !frame.includes("服务状态"));
    setup.mockInput.typeText("abc");
    await setup.waitForFrame((frame) => frame.includes("abc"));
  } finally {
    setup.renderer.destroy();
  }
});
test("信息视图打开期间输入不进入底层控件", async () => {
  const setup = await mount();
  try {
    setup.mockInput.typeText("/status");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("服务状态"));
    setup.mockInput.typeText("abc");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame.split("\n").find((row) => row.includes("abc"))).toBeUndefined();
    await setup.mockInput.pressKeys(["\u001b"], 30);
    await setup.waitForFrame((frame) => !frame.includes("服务状态"));
  } finally {
    setup.renderer.destroy();
  }
});

test("/usage 显示用量与上下文占比，Esc 关闭", async () => {
  const setup = await mount({
    telemetry: {
      usedTokens: 1200,
      contextLimit: 4000,
      pricing: { inputPerMillion: 3, outputPerMillion: 15 },
    },
  });
  try {
    setup.mockInput.typeText("/usage");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("用量") && frame.includes("1200") && frame.includes("30%"));
    expect(setup.captureCharFrame()).toContain("输入价：3/M");
    await setup.mockInput.pressKeys(["\u001b"], 30);
    await setup.waitForFrame((frame) => !frame.includes("上下文占用："));
  } finally {
    setup.renderer.destroy();
  }
});
