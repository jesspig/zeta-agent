import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createApprovalBroker } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";
import { createApprovalUiChannel } from "./approval-ui";

/**
 * 权限交互矩阵验收（AC-06）：选项切换、确认、全屏、子会话拒绝理由与并发排队，
 * 全部在真实 ZetaApp 接线与审批 broker 上断言。
 */
const noop = () => {};

function mount(ui: ReturnType<typeof createApprovalUiChannel>) {
  return testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[{ role: "user", content: "权限矩阵探针" }]}
        approvalUi={ui}
        onPush={noop}
        onSubmit={noop}
        onExit={noop}
      />
    ),
    { width: 100, height: 24 },
  );
}

test("权限选项：左右切换，「始终允许」展示模式清单并保存", async () => {
  const saved: Array<readonly string[]> = [];
  const ui = createApprovalUiChannel({ onAlwaysAllow: (patterns) => saved.push(patterns) });
  const broker = createApprovalBroker(ui.channel);
  const setup = await mount(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("权限矩阵探针"));
    const pending = broker.request({
      requestId: "req-matrix-1",
      stage: "plan",
      tool: "write",
      args: {},
      patterns: ["src/**"],
    } as never);
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 write"));
    setup.mockInput.pressArrow("right");
    await setup.waitForFrame((frame) => frame.includes("将始终放行：") && frame.includes("src/**"));
    setup.mockInput.pressEnter();
    const reply = await pending;
    expect(saved).toEqual([["src/**"]]);
    expect(reply.state).toBe("allowed-once");
  } finally {
    setup.renderer.destroy();
  }
});

test("权限全屏：ctrl+f 在停靠与全屏布局间切换", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const setup = await mount(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("权限矩阵探针"));
    const pending = broker.request({ requestId: "req-matrix-2", stage: "plan", tool: "bash", args: {} });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 bash"));
    const inlineFrame = setup.captureCharFrame();
    setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame !== inlineFrame);
    const fullscreenFrame = setup.captureCharFrame();
    setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame !== fullscreenFrame);
    setup.mockInput.pressKey("y" as never);
    await pending;
  } finally {
    setup.renderer.destroy();
  }
});

test("子会话拒绝先输入理由，回车提交带理由的拒绝", async () => {
  const ui = createApprovalUiChannel({ hasParentSession: () => true });
  const broker = createApprovalBroker(ui.channel);
  const setup = await mount(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("权限矩阵探针"));
    const pending = broker.request({ requestId: "req-matrix-3", stage: "plan", tool: "edit", args: {} });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 edit"));
    setup.mockInput.pressKey("n" as never);
    await setup.waitForFrame((frame) => frame.includes("拒绝理由"));
    setup.mockInput.typeText("不需要");
    await setup.waitForFrame((frame) => frame.includes("不需要"));
    setup.mockInput.pressEnter();
    const reply = await pending;
    expect(reply.state).toBe("rejected");
    expect(reply.reason).toBe("不需要");
  } finally {
    setup.renderer.destroy();
  }
});

test("并发权限请求排队：前一请求答复后才显示下一个", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const setup = await mount(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("权限矩阵探针"));
    const first = broker.request({ requestId: "req-matrix-4", stage: "plan", tool: "read", args: {} });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 read"));
    const second = broker.request({ requestId: "req-matrix-5", stage: "plan", tool: "glob", args: {} });
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("需要确认：工具 glob");
    setup.mockInput.pressKey("y" as never);
    await first;
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 glob"));
    setup.mockInput.pressKey("y" as never);
    await second;
  } finally {
    setup.renderer.destroy();
  }
});