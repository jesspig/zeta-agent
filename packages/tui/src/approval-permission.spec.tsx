import { expect, test } from "bun:test";
import { createApprovalBroker, type ApprovalChannel } from "@zeta-agent/agent";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "./theme-context";
import { ApprovalOverlay, approvalOptions, createApprovalUiChannel, type ApprovalUiOptions } from "./approval-ui";

function request(id: string, extras: Record<string, unknown> = {}): Parameters<ApprovalChannel["request"]>[0] {
  return { requestId: id, stage: "plan", tool: "write", args: { path: "x" }, reason: "需要写入", ...extras };
}

async function renderOverlay(ui: ReturnType<typeof createApprovalUiChannel>, width = 80, height = 24) {
  return testRender(
    () => (
      <ThemeProvider initial="dark">
        <ApprovalOverlay channel={ui} />
      </ThemeProvider>
    ),
    { width, height },
  );
}

test("权限队列：已显示的请求保持到答复，之后按顺序显示下一个", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const first = broker.request(request("q1"));
  const second = broker.request(request("q2"));
  expect(ui.pending()?.requestId).toBe("q1");
  expect(ui.queued?.()).toBe(2);
  ui.respond("allowed-once");
  expect(ui.pending()?.requestId).toBe("q2");
  ui.respond("rejected");
  expect((await first).state).toBe("allowed-once");
  expect((await second).state).toBe("rejected");
  expect(ui.pending()).toBeUndefined();
});

test("自动接受：隐藏提示并逐个答复未决请求，新请求直接答复", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const pendingA = broker.request(request("auto-a"));
  const pendingB = broker.request(request("auto-b"));
  expect(ui.pending()?.requestId).toBe("auto-a");
  ui.setAutoAccept?.(true);
  expect(ui.isAutoAccept?.()).toBe(true);
  expect(ui.pending()).toBeUndefined();
  expect((await pendingA).state).toBe("allowed-once");
  expect((await pendingB).state).toBe("allowed-once");
  const later = broker.request(request("auto-c"));
  expect(ui.pending()).toBeUndefined();
  expect((await later).state).toBe("allowed-once");
});

test("中止信号撤回请求并拒绝", async () => {
  const ui = createApprovalUiChannel();
  const controller = new AbortController();
  const pending = ui.channel.request(request("abort-1"), controller.signal);
  expect(ui.pending()?.requestId).toBe("abort-1");
  controller.abort();
  await expect(pending).rejects.toThrow("APPROVAL_CANCELLED");
  expect(ui.pending()).toBeUndefined();
});

test("选项矩阵：无模式时两项，有模式时出现始终允许", () => {
  expect(approvalOptions(request("o1")).map((option) => option.id)).toEqual(["allow", "reject"]);
  expect(approvalOptions(request("o2", { patterns: ["write:*"] })).map((option) => option.id)).toEqual([
    "allow",
    "always",
    "reject",
  ]);
});

test("始终允许：展示模式清单并回调保存", async () => {
  const saved: (readonly string[])[] = [];
  const ui = createApprovalUiChannel({ onAlwaysAllow: (patterns) => saved.push(patterns) });
  const pending = ui.channel.request(request("p1", { patterns: ["write:src/**", "write:docs/**"] }));
  const setup = await renderOverlay(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("始终允许"));
    setup.mockInput.pressArrow("right");
    await setup.waitForFrame((frame) => frame.includes("write:src/**"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => saved.length === 1);
    expect(saved[0]).toEqual(["write:src/**", "write:docs/**"]);
    expect((await pending).state).toBe("allowed-once");
  } finally {
    setup.renderer.destroy();
  }
});

test("子会话拒绝先进入理由输入，确认后携带理由", async () => {
  const options: ApprovalUiOptions = { hasParentSession: () => true };
  const ui = createApprovalUiChannel(options);
  const pending = ui.channel.request(request("child-1"));
  const setup = await renderOverlay(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 write"));
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame((frame) => frame.includes("拒绝理由"));
    setup.mockInput.typeText("不需要");
    setup.mockInput.pressEnter();
    await setup.waitForFrame(async () => ui.pending() === undefined);
    const reply = await pending;
    expect(reply.state).toBe("rejected");
    expect(reply.reason).toBe("不需要");
  } finally {
    setup.renderer.destroy();
  }
});

test("根会话拒绝立即生效；理由页转义返回提示", async () => {
  const ui = createApprovalUiChannel();
  const pending = ui.channel.request(request("root-1"));
  const setup = await renderOverlay(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("需要确认"));
    setup.mockInput.pressEscape();
    expect((await pending).state).toBe("rejected");
  } finally {
    setup.renderer.destroy();
  }
});

test("全屏切换：Ctrl+F 进入，转义先退出全屏不拒绝", async () => {
  const ui = createApprovalUiChannel();
  const pending = ui.channel.request(request("full-1"));
  const setup = await renderOverlay(ui);
  try {
    await setup.waitForFrame((frame) => frame.includes("需要确认"));
    setup.mockInput.pressKey("f" as never, { ctrl: true } as never);
    await setup.waitForFrame((frame) => frame.includes("还原"));
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.renderOnce();
    expect(ui.pending()?.requestId).toBe("full-1");
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame(() => ui.pending() === undefined);
    expect((await pending).state).toBe("rejected");
  } finally {
    setup.renderer.destroy();
  }
});
