import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaApp } from "./runtime";

const noop = (): void => {};

test("/q 别名触发退出", async () => {
  let exited = false;
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onExit={() => { exited = true; }} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/q");
    await setup.waitForFrame((frame) => frame.includes("/q"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => exited);
    expect(exited).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

test("/models 打开模型选择器", async () => {
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} modelList={[{ value: "model-a" }, { value: "model-b" }]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 100, height: 28 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/models");
    await setup.waitForFrame((frame) => frame.includes("/models"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("选择模型"));
    expect(setup.captureCharFrame()).toContain("model-a");
  } finally {
    setup.renderer.destroy();
  }
});

test("/cd 缺少参数时提示需要目录", async () => {
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/cd:");
    await setup.waitForFrame((frame) => frame.includes("/cd:"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("需要目录"));
  } finally {
    setup.renderer.destroy();
  }
});

test("/cd 参数在宿主无目录切换接口时给出失败原因", async () => {
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/cd C:/tmp");
    await setup.waitForFrame((frame) => frame.includes("/cd C:/tmp"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("切换目录失败") && frame.includes("目录切换接口"));
  } finally {
    setup.renderer.destroy();
  }
});

test("无参数命令带尾随文字时作为普通消息提交", async () => {
  const submitted: string[] = [];
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onCommand={(text) => { submitted.push(text); }} onExit={noop} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/clear 这不是命令");
    await setup.waitForFrame((frame) => frame.includes("/clear 这不是命令"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length > 0);
    expect(submitted).toEqual(["/clear 这不是命令"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("未知斜杠命令交给宿主作为普通消息", async () => {
  const submitted: string[] = [];
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onCommand={(text) => { submitted.push(text); }} onExit={noop} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/zzz");
    await setup.waitForFrame((frame) => frame.includes("/zzz"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length > 0);
    expect(submitted).toEqual(["/zzz"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("未接入宿主能力的命令给出明确反馈", async () => {
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={[]} onPush={noop} onSubmit={noop} onExit={noop} />,
    { width: 100, height: 28 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("/agents");
    await setup.waitForFrame((frame) => frame.includes("/agents"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("命令 /agents 在当前宿主不可用"));
  } finally {
    setup.renderer.destroy();
  }
});
