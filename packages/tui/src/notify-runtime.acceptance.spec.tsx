import { expect, spyOn, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { CliRenderEvents } from "@opentui/core";
import { createApprovalBroker } from "@zeta-agent/agent";
import { ZetaApp } from "./runtime";
import { createApprovalUiChannel } from "./approval-ui";
import { createSignal, type EventSource } from "./signal";
import type { NotifySettings } from "./notify";

/**
 * 通知运行时验收（AC-10）：设置经 props 进入运行时，声音/桌面通知按焦点与开关决策，
 * 权限请求与会话完成都会触发一次提醒。
 */
function source(): { source: EventSource; emit: (event: unknown) => void } {
  const signal = createSignal<unknown>(null);
  return {
    source: {
      subscribe(listener) {
        return signal.subscribe((event) => {
          if (event !== null) listener(event as never);
        });
      },
    },
    emit: (event) => signal.set(event),
  };
}

interface MountOptions {
  readonly notifications?: Partial<NotifySettings>;
  readonly source?: EventSource;
  readonly approvalUi?: ReturnType<typeof createApprovalUiChannel>;
}

function mount(options: MountOptions = {}) {
  return testRender(
    () => (
      <ZetaApp
        title="zeta"
        messages={[]}
        source={options.source}
        notifications={options.notifications}
        approvalUi={options.approvalUi}
        onPush={() => {}}
        onExit={() => {}}
      />
    ),
    { width: 80, height: 24, exitOnCtrlC: false },
  );
}

function captureStdout(): { writes: string[]; restore: () => void } {
  const writes: string[] = [];
  const spy = spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  }) as never);
  return { writes, restore: () => spy.mockRestore() };
}

test("会话完成时按设置播放完成音", async () => {
  const events = source();
  const setup = await mount({ source: events.source, notifications: { sound: true } });
  const output = captureStdout();
  try {
    await setup.renderOnce();
    events.emit({ type: "agent_start" });
    await setup.renderOnce();
    events.emit({ type: "agent_end", messages: [] });
    await setup.renderOnce();
    expect(output.writes.some((chunk) => chunk.includes("\u0007"))).toBe(true);
  } finally {
    output.restore();
    setup.renderer.destroy();
  }
});

test("焦点未知时抑制桌面通知", async () => {
  const events = source();
  const setup = await mount({ source: events.source, notifications: { desktop: true } });
  const output = captureStdout();
  try {
    await setup.renderOnce();
    events.emit({ type: "agent_start" });
    await setup.renderOnce();
    events.emit({ type: "agent_end", messages: [] });
    await setup.renderOnce();
    expect(output.writes.some((chunk) => chunk.includes("\u001b]9;"))).toBe(false);
  } finally {
    output.restore();
    setup.renderer.destroy();
  }
});

test("终端失焦时发送桌面通知", async () => {
  const events = source();
  const setup = await mount({ source: events.source, notifications: { desktop: true } });
  const output = captureStdout();
  try {
    await setup.renderOnce();
    (setup.renderer as unknown as { emit: (name: string) => void }).emit(CliRenderEvents.BLUR);
    events.emit({ type: "agent_start" });
    await setup.renderOnce();
    events.emit({ type: "agent_end", messages: [] });
    await setup.renderOnce();
    expect(output.writes.some((chunk) => chunk.includes("\u001b]9;") && chunk.includes("会话完成"))).toBe(true);
  } finally {
    output.restore();
    setup.renderer.destroy();
  }
});

test("权限请求触发提醒", async () => {
  const ui = createApprovalUiChannel();
  const broker = createApprovalBroker(ui.channel);
  const setup = await mount({ approvalUi: ui, notifications: { sound: true } });
  const output = captureStdout();
  try {
    await setup.renderOnce();
    const pending = broker.request({ requestId: "req-notify-1", stage: "plan", tool: "write", args: {} });
    await setup.waitForFrame((frame) => frame.includes("需要确认：工具 write"));
    expect(output.writes.some((chunk) => chunk.includes("\u0007"))).toBe(true);
    ui.respond("allowed-once");
    await pending;
  } finally {
    output.restore();
    setup.renderer.destroy();
  }
});
test("运行失败时发送失败通知并弹出错误提示", async () => {
  const events = source();
  const setup = await mount({ source: events.source, notifications: { desktop: true } });
  const output = captureStdout();
  try {
    await setup.renderOnce();
    (setup.renderer as unknown as { emit: (name: string) => void }).emit(CliRenderEvents.BLUR);
    events.emit({ type: "agent_start" });
    await setup.renderOnce();
    events.emit({ type: "run_error", error: { code: "RUN", message: "运行失败探针" } });
    await setup.waitForFrame((frame) => frame.includes("运行失败探针"));
    expect(output.writes.some((chunk) => chunk.includes("\u001b]9;") && chunk.includes("会话失败"))).toBe(true);
  } finally {
    output.restore();
    setup.renderer.destroy();
  }
});