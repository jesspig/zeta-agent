import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createApprovalBroker } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";
import { createApprovalUiChannel } from "./approval-ui";
import { createSignal, type EventSource } from "./signal";

const noop = () => {};

test("权限停靠：待审批时替换编辑器，允许后恢复编辑器与草稿", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[
          { role: "user", content: "审批探针提问" },
          { role: "assistant", content: "审批探针回复" },
        ]}
        approvalUi={ui}
        onPush={noop}
        onSubmit={noop}
        onExit={noop}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("审批探针回复"));
    setup.mockInput.typeText("审批前草稿");
    await setup.waitForFrame((frame) => frame.includes("审批前草稿"));
    const decided: string[] = [];
    const pending = broker
      .request({ requestId: "req-dock-1", stage: "plan", tool: "write", args: { path: "x" }, reason: "需要写入探针" })
      .then((d) => {
        decided.push(d.state);
        return d;
      });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 write"));
    const during = setup.captureCharFrame();
    expect(during).toContain("需要写入探针");
    expect(during).not.toContain("输入消息");
    setup.mockInput.pressKey("y" as never);
    await setup.waitForFrame(() => decided.length === 1);
    expect((await pending).state).toBe("allowed-once");
    await setup.waitForFrame((frame) => frame.includes("审批前草稿"));
  } finally {
    setup.renderer.destroy();
  }
});

test("权限停靠：拒绝后编辑器恢复", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[{ role: "user", content: "拒绝探针提问" }]}
        approvalUi={ui}
        onPush={noop}
        onSubmit={noop}
        onExit={noop}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("拒绝探针提问"));
    const pending = broker.request({
      requestId: "req-dock-2",
      stage: "plan",
      tool: "bash",
      args: {},
      reason: "需要执行探针",
    });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 bash"));
    setup.mockInput.pressKey("n" as never);
    expect((await pending).state).toBe("rejected");
    await setup.waitForFrame((frame) => frame.includes("输入消息"));
  } finally {
    setup.renderer.destroy();
  }
});

test("权限阻塞时工具保持可见，回复后输入区恢复", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const signal = createSignal<unknown>(null);
  const source: EventSource = {
    subscribe(listener) {
      return signal.subscribe((event) => {
        if (event !== null) listener(event as never);
      });
    },
  };
  const setup = await testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={source}
        approvalUi={ui}
        onPush={noop}
        onSubmit={noop}
        onExit={noop}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    await setup.renderOnce();
    // 进入会话路由后转录才挂载。
    setup.mockInput.typeText("开局");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    signal.set({ type: "tool_execution_start", toolCallId: "p1", toolName: "probe-tool", args: { path: "/probe/keep.ts" } });
    await setup.waitForFrame((frame) => frame.includes("probe-tool"));
    const pending = broker.request({ requestId: "req-keep-1", stage: "plan", tool: "write", args: {} });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 write"));
    expect(setup.captureCharFrame()).toContain("probe-tool");
    ui.respond("allowed-once");
    await pending;
    await setup.waitForFrame((frame) => frame.includes("输入消息"));
  } finally {
    setup.renderer.destroy();
  }
});