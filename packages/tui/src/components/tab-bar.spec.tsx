import { describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { testRender } from "@opentui/solid";
import { TabBar, TabContextMenu, visibleTabRange } from "./tab-bar";
import { spinnerFrame, type TabInfo, type TabState } from "../tabs";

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
  test("重命名态可内联编辑：输入后回车提交，Esc 取消", async () => {
    const [tabs, setTabs] = createSignal<TabState>({
      tabs: [{ id: "a", title: "旧名", renaming: true }],
      activeId: "a",
      recentClosed: [],
    });
    const commits: Array<[string, string]> = [];
    const cancels: string[] = [];
    const finishRename = (): void => {
      setTabs((current) => ({ ...current, tabs: current.tabs.map((tab) => (tab.id === "a" ? { ...tab, renaming: false } : tab)) }));
    };
    const setup = await testRender(
      () => (
        <TabBar
          state={tabs()}
          width={40}
          onRenameCommit={(id, title) => {
            commits.push([id, title]);
            setTabs((current) => ({ ...current, tabs: current.tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab)) }));
            finishRename();
          }}
          onRenameCancel={(id) => {
            cancels.push(id);
            finishRename();
          }}
        />
      ),
      { width: 40, height: 3 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("旧名"));
      setup.mockInput.typeText("z");
      await setup.waitForFrame((frame) => frame.includes("旧名z"));
      setup.mockInput.pressEnter();
      await setup.waitForFrame((frame) => frame.includes("旧名z") && !frame.includes("▏"));
      expect(commits).toEqual([["a", "旧名z"]]);
      setTabs((current) => ({ ...current, tabs: current.tabs.map((tab) => (tab.id === "a" ? { ...tab, renaming: true } : tab)) }));
      await setup.waitForFrame((frame) => frame.includes("▏"));
      await setup.mockInput.pressKeys(["\u001b"], 30);
      await setup.waitForFrame(() => cancels.length === 1);
      expect(cancels).toEqual(["a"]);
    } finally {
      setup.renderer.destroy();
    }
  });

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
      expect(frame).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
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

  test("右键菜单项可点击并触发动作", async () => {
    const runs: string[] = [];
    const setup = await testRender(
      () => (
        <TabContextMenu
          menu={{ targetId: "b", source: "tab" }}
          target={{ id: "b", title: "会话乙" }}
          recent={[]}
          onNew={() => runs.push("new")}
          onDismiss={() => runs.push("dismiss")}
        />
      ),
      { width: 40, height: 8 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("新建标签"));
      const rows = setup.captureCharFrame().split("\n");
      const rowIndex = rows.findIndex((row) => row.includes("新建标签"));
      await setup.mockMouse.click(3, rowIndex);
      await setup.renderOnce();
      expect(runs).toEqual(["new"]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("右键菜单支持键盘：下移回车执行，Esc 关闭", async () => {
    const runs: string[] = [];
    const setup = await testRender(
      () => (
        <TabContextMenu
          menu={{ targetId: "b", source: "tab" }}
          target={{ id: "b", title: "会话乙" }}
          recent={[]}
          onNew={() => runs.push("new")}
          onRename={() => runs.push("rename")}
          onDismiss={() => runs.push("dismiss")}
        />
      ),
      { width: 40, height: 8 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("新建标签"));
      setup.mockInput.pressArrow("down");
      setup.mockInput.pressEnter();
      await setup.renderOnce();
      expect(runs).toEqual(["rename"]);
      await setup.mockInput.pressKeys(["\u001b"], 30);
      await setup.renderOnce();
      expect(runs).toEqual(["rename", "dismiss"]);
    } finally {
      setup.renderer.destroy();
    }
  });
  test("忙碌标签显示旋转指示，关闭动画时显示静态标记", async () => {
    const busy: TabState = { tabs: [{ id: "a", title: "忙碌", busy: true }], activeId: "a", recentClosed: [] };
    const setup = await testRender(() => <TabBar state={busy} width={40} />, { width: 40, height: 3 });
    try {
      await setup.waitForFrame((frame) => frame.includes("忙碌"));
      await setup.waitForFrame((frame) => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(frame), { maxPasses: 200 });
    } finally {
      setup.renderer.destroy();
    }
    const still = await testRender(() => <TabBar state={busy} width={40} animations={false} />, { width: 40, height: 3 });
    try {
      await still.waitForFrame((frame) => frame.includes("忙碌"));
      expect(still.captureCharFrame()).toContain("*");
    } finally {
      still.renderer.destroy();
    }
  });
  test("旋转帧按 80ms 推进并无缝循环", () => {
    expect(spinnerFrame(0)).toBe("⠋");
    expect(spinnerFrame(80)).toBe("⠙");
    expect(spinnerFrame(800)).toBe("⠋");
    expect(spinnerFrame(-5)).toBe("⠋");
  });