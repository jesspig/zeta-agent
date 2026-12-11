import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

const noop = () => {};

test("模型显示单一事实源：选择器选 B 后界面全显示 B 且请求回调为 B", async () => {
  const changed: string[] = [];
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[
          { role: "user", content: "模型探针提问" },
          { role: "assistant", content: "模型探针回复" },
        ]}
        model="model-a"
        currentModel="model-a"
        modelList={[
          { value: "model-a", name: "Model A" },
          { value: "model-b", name: "Model B" },
        ]}
        onModelChange={(value) => {
          changed.push(value);
        }}
        onPush={noop}
        onSubmit={noop}
        onExit={noop}
      />
    ),
    { width: 120, height: 30 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("模型探针回复"));
    setup.mockInput.typeText("/model");
    await setup.waitForFrame((frame) => frame.includes("/model"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Model B"));
    // 打开时光标应在当前模型 A（带当前标记），下移一次到 B 后确认。
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => changed.length === 1);
    expect(changed).toEqual(["model-b"]);
    await setup.waitForFrame((frame) => frame.includes("model-b"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("model-b");
    expect(frame).not.toContain("model-a");
  } finally {
    setup.renderer.destroy();
  }
});
