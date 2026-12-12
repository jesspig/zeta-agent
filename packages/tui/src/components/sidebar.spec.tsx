import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Sidebar } from "./sidebar";
import { sidebarContent, type SidebarLayout } from "../sidebar";

const content = sidebarContent({
  sessionTitle: "会话甲",
  externalTools: { title: "外部工具", entries: ["工具一", "工具二", "工具三"] },
  todos: { title: "待办", entries: ["待办一"] },
  cwd: "/repo",
  branch: "develop",
  height: 30,
});

const inline: SidebarLayout = { presentation: "inline", width: 42, overlay: false, dimmed: false };
const drawer: SidebarLayout = { presentation: "drawer", width: 42, overlay: true, dimmed: true };

describe("T-35 侧栏视图", () => {
  test("内联侧栏显示标题、折叠摘要、条目与页脚", async () => {
    const setup = await testRender(() => <Sidebar layout={inline} content={content} />, { width: 80, height: 20 });
    try {
      await setup.waitForFrame((frame) => frame.includes("会话甲"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("外部工具 (3)");
      expect(frame).toContain("待办一");
      expect(frame).toContain("/repo");
      expect(frame).toContain("develop");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("抽屉遮罩点击关闭抽屉", async () => {
    let closed = 0;
    const setup = await testRender(
      () => <Sidebar layout={drawer} content={content} onClose={() => { closed += 1; }} />,
      { width: 80, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("会话甲"));
      await setup.mockMouse.click(70, 5);
      await setup.renderOnce();
      expect(closed).toBe(1);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("抽屉模式仍渲染内容，隐藏状态不占位", async () => {
    const setup = await testRender(() => <Sidebar layout={drawer} content={content} />, { width: 80, height: 20 });
    try {
      await setup.waitForFrame((frame) => frame.includes("会话甲"));
      expect(setup.captureCharFrame()).toContain("/repo");
    } finally {
      setup.renderer.destroy();
    }
    const hidden = await testRender(
      () => <Sidebar layout={{ presentation: "hidden", width: 0, overlay: false, dimmed: false }} content={content} />,
      { width: 40, height: 6 },
    );
    try {
      await hidden.renderOnce();
      expect(hidden.captureCharFrame()).not.toContain("会话甲");
    } finally {
      hidden.renderer.destroy();
    }
  });
});

  test("页脚只有路径可点开目录菜单", async () => {
    let opened = 0;
    const setup = await testRender(
      () => <Sidebar layout={inline} content={content} onOpenDirectory={() => { opened += 1; }} />,
      { width: 80, height: 20 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("develop"));
      const rows = setup.captureCharFrame().split("\n");
      const branchRow = rows.findIndex((row) => row.includes("develop"));
      await setup.mockMouse.click(3, branchRow);
      await setup.renderOnce();
      expect(opened).toBe(0);
      const cwdRow = rows.findIndex((row) => row.includes("/repo"));
      await setup.mockMouse.click(3, cwdRow);
      await setup.renderOnce();
      expect(opened).toBe(1);
    } finally {
      setup.renderer.destroy();
    }
  });