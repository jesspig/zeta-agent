import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

const noop = () => {};

function sessionApp() {
  return (
    <ZetaApp
      title="zeta"
      messages={[
        { role: "user", content: "草稿探针提问" },
        { role: "assistant", content: "草稿探针回复" },
      ]}
      model="probe-model"
      onPush={noop}
      onSubmit={noop}
      onExit={noop}
    />
  );
}

test("暂存：命令面板暂存当前草稿并清空，stash-pop 取回", async () => {
  const setup = await testRender(() => sessionApp(), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("草稿探针回复"));
    setup.mockInput.typeText("暂存探针文字");
    await setup.waitForFrame((frame) => frame.includes("暂存探针文字"));
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    setup.mockInput.typeText("stash");
    await setup.waitForFrame((frame) => frame.includes("stash:"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("已暂存 1 条"));
    expect(setup.captureCharFrame()).not.toContain("暂存探针文字");
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    setup.mockInput.typeText("stash-pop");
    await setup.waitForFrame((frame) => frame.includes("stash-pop:"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("暂存探针文字"));
    expect(setup.captureCharFrame()).toContain("暂存探针文字");
  } finally {
    setup.renderer.destroy();
  }
});

test("排队列表：入队后经对话框取回单条到编辑器", async () => {
  const setup = await testRender(() => sessionApp(), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("草稿探针回复"));
    setup.mockInput.typeText("排队探针文字");
    setup.mockInput.pressEnter({ meta: true });
    await setup.waitForFrame((frame) => frame.includes("排队 1"));
    setup.mockInput.pressKey("p" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("命令面板"));
    setup.mockInput.typeText("queue");
    await setup.waitForFrame((frame) => frame.includes("queue:"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("排队提示词") && frame.includes("排队探针文字"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => !frame.includes("排队提示词"));
    expect(setup.captureCharFrame()).toContain("排队探针文字");
  } finally {
    setup.renderer.destroy();
  }
});
