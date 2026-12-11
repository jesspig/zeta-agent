import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaEditor } from "./editor";

test("元信息行：有标签且高度足够时渲染，矮屏隐藏", async () => {
  const tall = await testRender(
    () => <ZetaEditor metaLabel="probe-provider · probe-model" onSubmit={() => {}} />,
    { width: 80, height: 20 },
  );
  try {
    await tall.waitForFrame((frame) => frame.includes("probe-model"));
    expect(tall.captureCharFrame()).toContain("probe-provider · probe-model");
  } finally {
    tall.renderer.destroy();
  }
  const short = await testRender(
    () => <ZetaEditor metaLabel="probe-provider · probe-model" onSubmit={() => {}} />,
    { width: 80, height: 10 },
  );
  try {
    await short.renderOnce();
    expect(short.captureCharFrame()).not.toContain("probe-model");
  } finally {
    short.renderer.destroy();
  }
});

test("圆角输入框：边框为圆角矩形且模型信息在框内右下角", async () => {
  const setup = await testRender(
    () => <ZetaEditor metaLabel="probe-provider · probe-model" onSubmit={() => {}} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("probe-model"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("╭");
    expect(frame).toContain("╰");
    const metaLine = frame.split("\n").find((line) => line.includes("probe-model")) ?? "";
    expect(metaLine.indexOf("probe-model")).toBeGreaterThan(30);
  } finally {
    setup.renderer.destroy();
  }
});

test("占位轮换：成功提交后切换下一项占位", async () => {
  const setup = await testRender(
    () => <ZetaEditor placeholders={["占位甲内容", "占位乙内容"]} onSubmit={() => {}} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("占位甲内容"));
    setup.mockInput.typeText("轮换探针");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("占位乙内容"));
    expect(setup.captureCharFrame()).toContain("占位乙内容");
  } finally {
    setup.renderer.destroy();
  }
});

test("排队计数：Alt+Enter 入队后状态行显示排队条数", async () => {
  const setup = await testRender(
    () => <ZetaEditor metaLabel="probe-model" onSubmit={() => {}} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("排队探针");
    await setup.waitForFrame((frame) => frame.includes("排队探针"));
    setup.mockInput.pressEnter({ meta: true });
    await setup.waitForFrame((frame) => frame.includes("排队 1"));
    expect(setup.captureCharFrame()).toContain("排队 1");
  } finally {
    setup.renderer.destroy();
  }
});

test("状态提示：工作状态下元信息行右侧显示中止提示", async () => {
  const setup = await testRender(
    () => <ZetaEditor metaLabel="probe-model" status="streaming" onSubmit={() => {}} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("Esc 中止"));
    expect(setup.captureCharFrame()).toContain("Esc 中止");
  } finally {
    setup.renderer.destroy();
  }
});
