import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { CommandPaletteView, type Command } from "./command-palette";

const COMMANDS: readonly Command[] = [
  { id: "clear", title: "Clear transcript" },
  { id: "exit", title: "Exit session" },
  { id: "model", title: "Switch model" },
];

test("U-09 命令面板：过滤、方向键导航、Enter 执行", async () => {
  const run: string[] = [];
  const setup = await testRender(
    () => (
      <CommandPaletteView
        commands={COMMANDS}
        onRun={(command) => { run.push(command.id); }}
        onCancel={() => {}}
      />
    ),
    { width: 48, height: 8 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("clear"));
    expect(setup.captureCharFrame()).toContain("Exit session");

    setup.mockInput.typeText("exit");
    await setup.waitForFrame((frame) => !frame.includes("Clear transcript"));
    expect(setup.captureCharFrame()).toContain("Exit session");

    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => run.length === 1);
    expect(run).toEqual(["exit"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("U-09 命令面板：↑↓ 改变选中项", async () => {
  const setup = await testRender(
    () => <CommandPaletteView commands={COMMANDS} onRun={() => {}} onCancel={() => {}} />,
    { width: 48, height: 8 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("> clear"));
    setup.mockInput.pressArrow("down");
    await setup.waitForFrame((frame) => frame.includes("> exit"));
    setup.mockInput.pressArrow("up");
    await setup.waitForFrame((frame) => frame.includes("> clear"));
  } finally {
    setup.renderer.destroy();
  }
});
const GROUPED: readonly Command[] = [
  { id: "session.new", title: "新建会话", group: "会话", shortcuts: ["leader+n"], suggested: true },
  { id: "tabs.close", title: "关闭标签", group: "标签", shortcuts: ["leader+w"] },
  { id: "model.list", title: "选择模型", group: "模型", shortcuts: ["leader+m"], suggested: true },
  { id: "app.exit", title: "退出", group: "应用", disabled: true },
];

test("U-09 命令面板：建议组置顶、分组标题与快捷键展示", async () => {
  const setup = await testRender(
    () => <CommandPaletteView commands={GROUPED} onRun={() => {}} onCancel={() => {}} />,
    { width: 60, height: 14 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("[建议]"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("[建议]");
    expect(frame).toContain("[标签]");
    expect(frame).toContain("[应用]");
    expect(frame).toContain("leader+w");
    expect(frame.indexOf("[建议]")).toBeLessThan(frame.indexOf("[标签]"));
  } finally {
    setup.renderer.destroy();
  }
});

test("U-09 命令面板：禁用命令回车不执行", async () => {
  const run: string[] = [];
  const setup = await testRender(
    () => <CommandPaletteView commands={[GROUPED[3] as Command]} onRun={(command) => { run.push(command.id); }} onCancel={() => {}} />,
    { width: 50, height: 8 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("退出"));
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(run).toEqual([]);
  } finally {
    setup.renderer.destroy();
  }
});

test("U-09 命令面板：无匹配时显示空态", async () => {
  const setup = await testRender(
    () => <CommandPaletteView commands={GROUPED} onRun={() => {}} onCancel={() => {}} />,
    { width: 50, height: 8 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("新建会话"));
    setup.mockInput.typeText("zzzz");
    await setup.waitForFrame((frame) => frame.includes("无匹配命令"));
  } finally {
    setup.renderer.destroy();
  }
});
test("U-09 命令面板：长列表滚动时选中项保持可见", async () => {
  const many = Array.from({ length: 30 }, (_, index) => ({ id: `cmd-${String(index)}`, title: `命令 ${String(index)}` }));
  const setup = await testRender(
    () => <CommandPaletteView commands={many} onRun={() => {}} onCancel={() => {}} />,
    { width: 50, height: 8 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("命令 0"));
    await setup.mockInput.pressKeys(Array.from({ length: 20 }, () => "ARROW_DOWN" as const));
    await setup.waitForFrame((frame) => frame.includes("> cmd-20"));
    expect(setup.captureCharFrame()).not.toContain("cmd-0:");
  } finally {
    setup.renderer.destroy();
  }
});

test("U-09 命令面板：无命令时显示空态", async () => {
  const setup = await testRender(
    () => <CommandPaletteView commands={[]} onRun={() => {}} onCancel={() => {}} />,
    { width: 40, height: 6 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("无匹配命令"));
  } finally {
    setup.renderer.destroy();
  }
});
