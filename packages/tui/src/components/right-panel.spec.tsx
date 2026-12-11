import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { RightPanel } from "./right-panel";
import { openPanel, closedPanel, type RightPanelState } from "../panel";

const parallel: RightPanelState = { ...openPanel(closedPanel(), "plugin", 120), width: 30 };

describe("T-35 右栏视图", () => {
  test("并排面板显示分隔条、标题与内容", async () => {
    const setup = await testRender(
      () => <RightPanel state={parallel} availableWidth={120}><text>PANEL-BODY</text></RightPanel>,
      { width: 120, height: 10 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("PANEL-BODY"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("面板");
      expect(frame).toContain("││");
      expect(frame).toContain("[全屏]");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("全屏面板隐藏分隔条并显示切回并排入口", async () => {
    const full: RightPanelState = { ...parallel, presentation: "fullscreen", focus: "right" };
    const setup = await testRender(
      () => <RightPanel state={full} availableWidth={80}><text>FULL-BODY</text></RightPanel>,
      { width: 80, height: 10 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("FULL-BODY"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("[并排]");
      expect(frame).not.toContain("││");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("终端标签渲染终端内容，关闭状态不渲染", async () => {
    const terminal: RightPanelState = { ...parallel, kind: "terminal" };
    const setup = await testRender(
      () => <RightPanel state={terminal} availableWidth={120} terminal={<text>TERM-OUT</text>} />,
      { width: 120, height: 10 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("TERM-OUT"));
      expect(setup.captureCharFrame()).toContain("终端");
    } finally {
      setup.renderer.destroy();
    }
    const closed = await testRender(
      () => <RightPanel state={closedPanel()} availableWidth={80} />,
      { width: 80, height: 6 },
    );
    try {
      await closed.renderOnce();
      expect(closed.captureCharFrame()).not.toContain("面板");
    } finally {
      closed.renderer.destroy();
    }
  });
});
