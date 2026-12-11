import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaEditor, type ShellRunResult } from "./editor";

test("Shell 模式：感叹号进入、提交经宿主执行并回显结果", async () => {
  const ran: string[] = [];
  const results: readonly ShellRunResult[] = [];
  const seen: string[] = [];
  const setup = await testRender(
    () => (
      <ZetaEditor
        metaLabel="probe-model"
        onSubmit={() => {}}
        onShellCommand={(command) => {
          ran.push(command);
          return { ok: true, output: "hi-output" };
        }}
        onShellResult={(command, result) => {
          seen.push(command);
          (results as ShellRunResult[]).push(result);
        }}
      />
    ),
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("!");
    await setup.waitForFrame((frame) => frame.includes("Shell 命令，Esc 退出"));
    setup.mockInput.typeText("echo hi");
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => seen.length === 1);
    expect(ran).toEqual(["echo hi"]);
    expect(seen).toEqual(["echo hi"]);
    expect(results[0]?.output).toBe("hi-output");
  } finally {
    setup.renderer.destroy();
  }
});

test("Shell 模式：Esc 退出回普通模式", async () => {
  const setup = await testRender(
    () => <ZetaEditor placeholders={["普通占位探针"]} onSubmit={() => {}} />,
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("!");
    await setup.waitForFrame((frame) => frame.includes("Shell 命令，Esc 退出"));
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame((frame) => frame.includes("普通占位探针"));
    expect(setup.captureCharFrame()).not.toContain("Shell 命令，Esc 退出");
  } finally {
    setup.renderer.destroy();
  }
});

test("Shell 模式：宿主未接线时报错并保留输入", async () => {
  const errors: unknown[] = [];
  const setup = await testRender(
    () => (
      <ZetaEditor
        onSubmit={() => {}}
        onSubmitError={(error) => {
          errors.push(error);
        }}
      />
    ),
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("!echo hi");
    await setup.waitForFrame((frame) => frame.includes("echo hi"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => errors.length === 1);
    expect(setup.captureCharFrame()).toContain("echo hi");
  } finally {
    setup.renderer.destroy();
  }
});

test("Shell 模式：禁止取回排队提示词", async () => {
  const setup = await testRender(
    () => (
      <ZetaEditor
        metaLabel="probe-model"
        onSubmit={() => {}}
        onShellCommand={() => ({ ok: true, output: "" })}
        onShellResult={() => {}}
      />
    ),
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("queued-one");
    setup.mockInput.pressEnter({ meta: true });
    await setup.waitForFrame((frame) => frame.includes("排队 1"));
    setup.mockInput.typeText("!");
    await setup.waitForFrame((frame) => frame.includes("Shell 命令，Esc 退出"));
    setup.mockInput.pressArrow("up", { meta: true });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("排队 1");
    expect(frame).not.toContain("queued-one");
  } finally {
    setup.renderer.destroy();
  }
});
