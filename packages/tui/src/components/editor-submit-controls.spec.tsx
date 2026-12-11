import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaEditor, type SubmitMode } from "./editor";

interface MountOptions {
  readonly status?: "idle" | "streaming" | "tool";
  readonly onNotify?: (text: string) => void;
  readonly onInterrupt?: () => void;
  readonly onBackground?: () => void;
  readonly onExit?: () => void;
  readonly submitted?: { text: string; mode?: SubmitMode }[];
}

function mount(options: MountOptions = {}) {
  const submitted = options.submitted ?? [];
  return testRender(
    () => (
      <ZetaEditor
        metaLabel="probe-model"
        status={options.status}
        onNotify={options.onNotify}
        onInterrupt={options.onInterrupt}
        onBackground={options.onBackground}
        onExit={options.onExit}
        onSubmitWithMode={(text, mode) => { submitted.push({ text, mode }); }}
        onSubmit={() => {}}
      />
    ),
    { width: 64, height: 16, kittyKeyboard: true, exitOnCtrlC: false },
  );
}

describe("T-22 提交、换行与排队", () => {
  test("Ctrl+J 与 Ctrl+Enter 插入换行且不提交", async () => {
    const submitted: { text: string; mode?: SubmitMode }[] = [];
    const setup = await mount({ submitted });
    try {
      setup.mockInput.typeText("first");
      await setup.waitForFrame((frame) => frame.includes("first"));
      setup.mockInput.pressKey("j" as never, { ctrl: true } as never);
      await setup.renderOnce();
      setup.mockInput.typeText("second");
      await setup.waitForFrame((frame) => frame.includes("second"));
      setup.mockInput.pressEnter({ ctrl: true });
      await setup.renderOnce();
      expect(submitted).toEqual([]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("leader+回车排队，空回车立即插入队首", async () => {
    const submitted: { text: string; mode?: SubmitMode }[] = [];
    const setup = await mount({ submitted });
    try {
      setup.mockInput.typeText("queued-a");
      await setup.waitForFrame((frame) => frame.includes("queued-a"));
      setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
      setup.mockInput.pressEnter();
      await setup.waitForFrame((frame) => frame.includes("排队 1"));
      expect(submitted).toEqual([{ text: "queued-a", mode: "follow-up" }]);

      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => submitted.length === 2);
      expect(submitted[1]).toEqual({ text: "queued-a", mode: "steer" });
    } finally {
      setup.renderer.destroy();
    }
  });

  test("shell 模式下排队被拒绝并给出警告", async () => {
    const notices: string[] = [];
    const setup = await mount({ onNotify: (text) => notices.push(text) });
    try {
      setup.mockInput.typeText("!");
      await setup.waitForFrame((frame) => frame.includes("Shell 命令"));
      setup.mockInput.typeText("echo hi");
      await setup.waitForFrame((frame) => frame.includes("echo hi"));
      setup.mockInput.pressEnter({ meta: true });
      await setup.waitForFrame(() => notices.length === 1);
      expect(notices).toEqual(["此提示无法排队"]);
      expect(setup.captureCharFrame()).not.toContain("排队 1");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("退出词提交后调用退出回调并清空输入", async () => {
    let exited = 0;
    const setup = await mount({ onExit: () => { exited += 1; } });
    try {
      setup.mockInput.typeText("exit");
      await setup.waitForFrame((frame) => frame.includes("exit"));
      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => exited === 1);
      expect(exited).toBe(1);
      await setup.waitForFrame((frame) => !frame.includes("exit"));
      expect(setup.captureCharFrame()).not.toContain("exit");
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("T-22 中断与后台化", () => {
  test("运行中 Esc 两次：第一次进入确认态，第二次请求中断", async () => {
    let interrupted = 0;
    const setup = await mount({ status: "streaming", onInterrupt: () => { interrupted += 1; } });
    try {
      await setup.waitForFrame((frame) => frame.includes("Esc 中止"));
      setup.mockInput.pressEscape();
      await setup.waitForFrame((frame) => frame.includes("再次 Esc 中断"));
      expect(interrupted).toBe(0);
      setup.mockInput.pressEscape();
      await setup.waitForFrame(() => interrupted === 1);
      expect(interrupted).toBe(1);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("运行中 Ctrl+B 转入后台；空闲时 Ctrl+B 是左移", async () => {
    let backgrounded = 0;
    const running = await mount({ status: "streaming", onBackground: () => { backgrounded += 1; } });
    try {
      running.mockInput.pressKey("b" as never, { ctrl: true } as never);
      await running.waitForFrame(() => backgrounded === 1);
      expect(backgrounded).toBe(1);
    } finally {
      running.renderer.destroy();
    }
    const idle = await mount();
    try {
      idle.mockInput.typeText("abc");
      await idle.waitForFrame((frame) => frame.includes("abc"));
      idle.mockInput.pressKey("b" as never, { ctrl: true } as never);
      idle.mockInput.typeText("X");
      await idle.waitForFrame((frame) => frame.includes("abXc"));
      expect(idle.captureCharFrame()).toContain("abXc");
    } finally {
      idle.renderer.destroy();
    }
  });
});

describe("T-22 清空", () => {
  test("Ctrl+C 清空文本与附件占位", async () => {
    const setup = await mount();
    try {
      setup.mockInput.typeText("this draft is long enough");
      await setup.waitForFrame((frame) => frame.includes("long enough"));
      setup.mockInput.pressCtrlC();
      await setup.waitForFrame((frame) => !frame.includes("long enough"));
      setup.mockInput.typeText("short");
      await setup.waitForFrame((frame) => frame.includes("short"));
      setup.mockInput.pressCtrlC();
      await setup.waitForFrame((frame) => !frame.includes("short"));
      // 空输入时 Ctrl+C 不清空也不消费：编辑器仍可继续输入。
      setup.mockInput.pressCtrlC();
      setup.mockInput.typeText("after");
      await setup.waitForFrame((frame) => frame.includes("after"));
    } finally {
      setup.renderer.destroy();
    }
  });
});
describe("T-23 多行历史边界", () => {
  test("多行输入先在上下行间移动，首行再上翻历史，末行下翻恢复草稿与模式", async () => {
    const submitted: { text: string; mode?: SubmitMode }[] = [];
    const setup = await mount({ submitted });
    try {
      setup.mockInput.typeText("old-entry");
      await setup.waitForFrame((frame) => frame.includes("old-entry"));
      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => submitted.length === 1);

      setup.mockInput.typeText("line1");
      setup.mockInput.pressKey("j" as never, { ctrl: true } as never);
      setup.mockInput.typeText("line2");
      await setup.waitForFrame((frame) => frame.includes("line1") && frame.includes("line2"));

      setup.mockInput.pressArrow("up");
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain("line1");
      setup.mockInput.pressArrow("up");
      await setup.waitForFrame((frame) => frame.includes("old-entry") && !frame.includes("line1"));
      setup.mockInput.pressArrow("down");
      await setup.waitForFrame((frame) => frame.includes("line1") && frame.includes("line2"));
      expect(setup.captureCharFrame()).not.toContain("old-entry");
    } finally {
      setup.renderer.destroy();
    }
  });
});
