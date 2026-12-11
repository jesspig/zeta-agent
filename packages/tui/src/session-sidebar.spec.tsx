import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

const noop = () => {};

function sessionApp() {
  return (
    <ZetaApp
      title="zeta"
      messages={[
        { role: "user", content: "侧栏探针提问" },
        { role: "assistant", content: "侧栏探针回复" },
      ]}
      model="probe-model"
      provider="probe-provider"
      cwd="/probe/workspace"
      onPush={noop}
      onSubmit={noop}
      onExit={noop}
    />
  );
}

test("侧边栏：宽 120 显示模型与提供方信息，宽 64 自动隐藏", async () => {
  const wide = await testRender(() => sessionApp(), { width: 120, height: 30 });
  try {
    await wide.waitForFrame((frame) => frame.includes("模型"));
    const frame = wide.captureCharFrame();
    expect(frame).toContain("probe-model");
    expect(frame).toContain("probe-provider");
    expect(frame).toContain("目录");
  } finally {
    wide.renderer.destroy();
  }
  const narrow = await testRender(() => sessionApp(), { width: 64, height: 30 });
  try {
    await narrow.renderOnce();
    const frame = narrow.captureCharFrame();
    expect(frame).not.toContain("模型");
    expect(frame).toContain("侧栏探针回复");
  } finally {
    narrow.renderer.destroy();
  }
});

test("侧边栏：缩放隐藏与恢复不丢编辑器草稿", async () => {
  const setup = await testRender(() => sessionApp(), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("模型"));
    setup.mockInput.typeText("草稿探针文字");
    await setup.waitForFrame((frame) => frame.includes("草稿探针文字"));
    setup.resize(60, 30);
    await setup.waitForFrame((frame) => !frame.includes("模型") && frame.includes("草稿探针文字"));
    setup.resize(120, 30);
    await setup.waitForFrame((frame) => frame.includes("模型") && frame.includes("草稿探针文字"));
    expect(setup.captureCharFrame()).toContain("草稿探针文字");
  } finally {
    setup.renderer.destroy();
  }
});

test("侧边栏：/sidebar 命令切换显隐", async () => {
  const setup = await testRender(() => sessionApp(), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("模型"));
    setup.mockInput.typeText("/sidebar");
    await setup.waitForFrame((frame) => frame.includes("/sidebar"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => !frame.includes("模型"));
    setup.mockInput.typeText("/sidebar");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("模型"));
  } finally {
    setup.renderer.destroy();
  }
});
