import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { HelpOverlay } from "./help-overlay";
import { FooterHints, WhichKey, hintLine } from "./hint-bar";
import type { HelpSection } from "../command-catalog";

const sections: readonly HelpSection[] = [
  { id: "tabs", title: "标签", entries: [{ id: "tabs.next", title: "下一个标签", shortcuts: ["ctrl+tab"] }] },
  { id: "global", title: "通用", entries: [{ id: "help.show", title: "显示帮助", shortcuts: ["leader+h", "?"] }] },
];

describe("T-36 帮助与键位提示", () => {
  test("帮助对话框按上下文列出命令、快捷键与输入区键位", async () => {
    const setup = await testRender(
      () => <HelpOverlay sections={sections} editorKeys={["Enter 提交"]} onClose={() => {}} />,
      { width: 80, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("下一个标签"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("标签");
      expect(frame).toContain("ctrl+tab");
      expect(frame).toContain("leader+h, ?");
      expect(frame).toContain("Enter 提交");
      expect(frame).toContain("Ctrl+P");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("footer 提示只显示有绑定的命令并截断到宽度", async () => {
    const hints = [
      { id: "tabs.next", label: "下一个标签", shortcuts: ["ctrl+tab"] },
      { id: "tabs.prev", label: "上一个标签", shortcuts: ["ctrl+shift+tab"] },
    ];
    expect(hintLine(hints)).toBe("ctrl+tab 下一个标签 · ctrl+shift+tab 上一个标签");
    const setup = await testRender(() => <FooterHints hints={hints} width={40} />, { width: 40, height: 2 });
    try {
      await setup.waitForFrame((frame) => frame.includes("下一个标签"));
      expect(setup.captureCharFrame()).not.toContain("上一个标签");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("which-key 显示前缀后的候选键与命令标题", async () => {
    const setup = await testRender(
      () => <WhichKey prefix="leader+" entries={[{ key: "w", title: "关闭标签" }, { key: "s", title: "切换侧栏" }]} />,
      { width: 60, height: 10 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("关闭标签"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("leader+ …");
      expect(frame).toContain("切换侧栏");
    } finally {
      setup.renderer.destroy();
    }
  });
});
