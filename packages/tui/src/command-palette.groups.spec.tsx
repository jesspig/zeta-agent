import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { CommandPaletteView, commandListOptions, suggestedCommandIds, type Command } from "./command-palette";

const COMMANDS: readonly Command[] = [
  { id: "session.new", title: "新建会话", group: "会话", shortcut: "ctrl+n", suggested: true },
  { id: "models", title: "切换模型", group: "模型", shortcut: "ctrl+l", suggested: true },
  { id: "settings", title: "打开设置", group: "设置" },
];

test("建议命令与列表选项映射", () => {
  expect(suggestedCommandIds(COMMANDS)).toEqual(["session.new", "models"]);
  const options = commandListOptions(COMMANDS);
  expect(options[0]).toMatchObject({ value: "session.new", category: "会话", footer: "ctrl+n" });
  expect(options[0]?.title).toContain("session.new");
  expect(options[2]).toMatchObject({ value: "settings", category: "设置" });
  expect(options[2]?.footer).toBeUndefined();
});

test("命令面板：未搜索时建议组置顶并复制条目，搜索后扁平化", async () => {
  const setup = await testRender(
    () => <CommandPaletteView commands={COMMANDS} onRun={() => {}} onCancel={() => {}} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("建议"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("建议");
    expect(frame.split("新建会话").length - 1).toBe(2);
    setup.mockInput.typeText("设置");
    await setup.waitForFrame((frame) => !frame.includes("建议"));
    expect(setup.captureCharFrame()).toContain("打开设置");
  } finally {
    setup.renderer.destroy();
  }
});

test("命令面板：鼠标悬停与点击执行", async () => {
  const run: string[] = [];
  const setup = await testRender(
    () => <CommandPaletteView commands={COMMANDS} onRun={(command) => run.push(command.id)} onCancel={() => {}} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("建议"));
    // 建议组：标题行 y=7? 对话框自 6 起：边框 6，搜索 7，建议头 8，第一条 9，第二条 10。
    await setup.mockMouse.moveTo(20, 10);
    await setup.waitForFrame((frame) => frame.includes("> models: 切换模型"));
    await setup.mockMouse.click(20, 10);
    await setup.waitForFrame(() => run.length === 1);
    expect(run).toEqual(["models"]);
  } finally {
    setup.renderer.destroy();
  }
});
