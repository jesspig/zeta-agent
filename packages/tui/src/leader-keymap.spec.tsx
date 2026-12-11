import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

const noop = () => {};

function sessionApp(onExit: () => void) {
  return (
    <ZetaApp
      title="zeta"
      messages={[
        { role: "user", content: "领导键探针提问" },
        { role: "assistant", content: "领导键探针回复" },
      ]}
      model="probe-model"
      onPush={noop}
      onSubmit={noop}
      onExit={onExit}
    />
  );
}

test("领导键集成：Ctrl+X 后按 M 打开模型选择且不把 M 写进草稿", async () => {
  const setup = await testRender(() => sessionApp(noop), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("领导键探针回复"));
    setup.mockInput.typeText("草稿探针XYZ");
    await setup.waitForFrame((frame) => frame.includes("草稿探针XYZ"));
    setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("m" as never);
    await setup.waitForFrame((frame) => frame.includes("选择模型"));
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame((frame) => frame.includes("草稿探针XYZ"));
    expect(setup.captureCharFrame()).not.toContain("草稿探针XYZm");
  } finally {
    setup.renderer.destroy();
  }
});

test("领导键集成：Ctrl+X 后按 Q 在空输入时退出", async () => {
  let exited = false;
  const setup = await testRender(() => sessionApp(() => { exited = true; }), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("领导键探针回复"));
    setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("q" as never);
    await setup.waitForFrame(() => exited);
    expect(exited).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

test("领导键集成：Ctrl+X 后按 Q 在有草稿时不退出", async () => {
  let exited = false;
  const setup = await testRender(() => sessionApp(() => { exited = true; }), { width: 120, height: 30 });
  try {
    await setup.waitForFrame((frame) => frame.includes("领导键探针回复"));
    setup.mockInput.typeText("草稿探针");
    await setup.waitForFrame((frame) => frame.includes("草稿探针"));
    setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
    setup.mockInput.pressKey("q" as never);
    await setup.renderOnce();
    expect(exited).toBe(false);
    expect(setup.captureCharFrame()).toContain("草稿探针");
  } finally {
    setup.renderer.destroy();
  }
});
