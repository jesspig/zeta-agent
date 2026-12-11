import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createApprovalBroker } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";
import { createApprovalUiChannel } from "./approval-ui";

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
    // 草稿回填后占位不再显示，故只断言草稿可见（编辑器已恢复承载文本）。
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
