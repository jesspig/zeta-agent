import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { TabBar, TabContextMenu, visibleTabRange } from "./tab-bar";
import type { TabInfo, TabState } from "../tabs";

const state: TabState = {
  tabs: [
    { id: "a", title: "会话甲" },
    { id: "b", title: "会话乙", unread: true },
    { id: "c", title: "会话丙", busy: true, project: "proj", branch: "main" },
  ],
  activeId: "b",
  recentClosed: [],
};

describe("T-34 标签栏视图", () => {
  test("横向标签显示标题、未读/忙碌指示与新建按钮", async () => {
    const setup = await testRender(
      () => <TabBar state={state} width={60} indicatorStyle="status" />,
      { width: 60, height: 4 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("会话甲"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("会话乙");
      expect(frame).toContain("●");
      expect(frame).toContain("*");
      expect(frame).toContain("+");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("竖向紧凑标签只显示序号，宽标签显示第二行详情", async () => {
    const compact = await testRender(
      () => <TabBar state={state} orientation="vertical" width={10} indicatorStyle="index" />,
      { width: 10, height: 6 },
    );
    try {
      await compact.waitForFrame((frame) => frame.includes("1"));
      const frame = compact.captureCharFrame();
      expect(frame).not.toContain("会话甲");
    } finally {
      compact.renderer.destroy();
    }
    const wide = await testRender(
      () => <TabBar state={state} orientation="vertical" width={42} />,
      { width: 42, height: 8 },
    );
    try {
      await wide.waitForFrame((frame) => frame.includes("会话丙"));
      expect(wide.captureCharFrame()).toContain("proj · main");
    } finally {
      wide.renderer.destroy();
    }
  });

  test("溢出范围以当前标签为中心并报告两侧隐藏数", () => {
    expect(visibleTabRange(3, 5, 1)).toEqual({ start: 0, end: 3, hiddenLeft: 0, hiddenRight: 0 });
    expect(visibleTabRange(10, 4, 5)).toEqual({ start: 3, end: 7, hiddenLeft: 3, hiddenRight: 3 });
    expect(visibleTabRange(5, 0, 0)).toEqual({ start: 0, end: 0, hiddenLeft: 0, hiddenRight: 5 });
  });

  test("右键菜单列出标签操作与最近关闭项", async () => {
    const target: TabInfo = { id: "b", title: "会话乙" };
    const setup = await testRender(
      () => (
        <TabContextMenu
          menu={{ targetId: "b", source: "tab" }}
          target={target}
          recent={[{ tab: { id: "z", title: "旧会话" }, index: 0 }]}
        />
      ),
      { width: 40, height: 8 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("重命名"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("复制会话标识");
      expect(frame).toContain("关闭");
    } finally {
      setup.renderer.destroy();
    }
    const recent = await testRender(
      () => <TabContextMenu menu={{ source: "new" }} recent={[]} />,
      { width: 40, height: 6 },
    );
    try {
      await recent.waitForFrame((frame) => frame.includes("最近关闭"));
      expect(recent.captureCharFrame()).toContain("无记录");
    } finally {
      recent.renderer.destroy();
    }
  });
});
