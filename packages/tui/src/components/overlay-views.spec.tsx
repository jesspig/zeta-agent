import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import {
  MigrationOverlay,
  ReconnectOverlay,
  StartupLoadingOverlay,
  ThemeErrorOverlay,
  UpdateDialogOverlay,
  UpdateNotificationOverlay,
  VersionHighlightOverlay,
} from "./overlay-views";

test("启动加载：底部居中显示旋转指示器与文字，关闭动画时为静态省略号", async () => {
  const setup = await testRender(() => <StartupLoadingOverlay label="正在载入探针" />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const rows = setup.captureCharFrame().split("\n");
    const row = rows.findIndex((line) => line.includes("正在载入探针"));
    expect(row).toBeGreaterThanOrEqual(20);
    expect(rows[row]?.indexOf("正在载入探针")).toBeGreaterThan(20);
  } finally {
    setup.renderer.destroy();
  }
  const still = await testRender(() => <StartupLoadingOverlay animations={false} />, { width: 80, height: 24 });
  try {
    await still.renderOnce();
    expect(still.captureCharFrame()).toContain("…");
  } finally {
    still.renderer.destroy();
  }
});

test("重连：全屏遮罩中显示说明，不改变路由", async () => {
  const setup = await testRender(() => <ReconnectOverlay message="重连探针中" />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("重连探针中");
    expect(frame).toContain("路由保持不变");
  } finally {
    setup.renderer.destroy();
  }
});

test("迁移：右上角卡片显示标签与计数", async () => {
  const setup = await testRender(() => <MigrationOverlay label="迁移探针" completed={3} total={10} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("迁移探针");
    expect(frame).toContain("3/10");
  } finally {
    setup.renderer.destroy();
  }
});

test("主题错误：显示主题名与错误消息，点击关闭", async () => {
  let dismissed = 0;
  const setup = await testRender(
    () => <ThemeErrorOverlay themeName="probe-theme" message="调色板无效" onDismiss={() => { dismissed += 1; }} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("probe-theme");
    expect(frame).toContain("调色板无效");
    await setup.mockMouse.click(40, 2);
    await setup.renderOnce();
    expect(dismissed).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("更新通知：显示版本，点击查看后回调", async () => {
  let viewed = 0;
  const setup = await testRender(
    () => <UpdateNotificationOverlay version="9.9.9" onView={() => { viewed += 1; }} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("9.9.9");
    expect(frame).toContain("查看更新");
    await setup.mockMouse.click(24, 3);
    await setup.renderOnce();
    expect(viewed).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("更新对话框：默认激活最后一个按钮，Tab 切换后可执行安装", async () => {
  const calls: string[] = [];
  const setup = await testRender(
    () => (
      <UpdateDialogOverlay
        status="available"
        version="2.0.0"
        onClose={() => calls.push("close")}
        onInstall={() => calls.push("install")}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("2.0.0");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toEqual(["close"]);
    setup.mockInput.pressTab();
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toEqual(["close", "install"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("更新对话框：转义关闭", async () => {
  let closed = 0;
  const setup = await testRender(
    () => <UpdateDialogOverlay status="available" onClose={() => { closed += 1; }} />,
    { width: 100, height: 24 },
  );
  try {
    await setup.renderOnce();
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.renderOnce();
    expect(closed).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("更新对话框：安装中按钮禁用，回车无动作", async () => {
  const calls: string[] = [];
  const setup = await testRender(
    () => (
      <UpdateDialogOverlay
        status="installing"
        onClose={() => calls.push("close")}
        onInstall={() => calls.push("install")}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("安装中");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toEqual([]);
  } finally {
    setup.renderer.destroy();
  }
});

test("版本高亮：回车与转义都关闭", async () => {
  let closed = 0;
  const first = await testRender(
    () => <VersionHighlightOverlay version="3.1.0" highlights={["新功能甲", "修复乙"]} onClose={() => { closed += 1; }} />,
    { width: 100, height: 30 },
  );
  try {
    await first.renderOnce();
    const frame = first.captureCharFrame();
    expect(frame).toContain("3.1.0");
    expect(frame).toContain("新功能甲");
    first.mockInput.pressEnter();
    await first.renderOnce();
    expect(closed).toBe(1);
  } finally {
    first.renderer.destroy();
  }
  const second = await testRender(
    () => <VersionHighlightOverlay version="3.1.0" onClose={() => { closed += 1; }} />,
    { width: 100, height: 30 },
  );
  try {
    await second.renderOnce();
    await second.mockInput.pressKeys(["\x1b"], 30);
    await second.renderOnce();
    expect(closed).toBe(2);
  } finally {
    second.renderer.destroy();
  }
});

