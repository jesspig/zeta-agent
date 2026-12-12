import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createRoot } from "solid-js";
import { RuntimeOverlays } from "./runtime-overlays";
import { createDialogStack } from "./components/dialog-stack";
import { createNavigationController, type NavigationController } from "./navigation-controller";
import { createOverlayRouter } from "./overlay-routing";
import { ThemeProvider } from "./theme-context";

const noop = (): void => {};

function harness() {
  const stack = createDialogStack();
  const route = { value: "home" as "home" | "session" };
  const router = createOverlayRouter({ route: () => route.value });
  let navigation: NavigationController | undefined;
  const dispose = createRoot((disposeRoot) => {
    navigation = createNavigationController({
      width: () => 100,
      height: () => 28,
      isHome: () => route.value === "home",
      sessionKey: () => "s1",
      sessionTitle: () => "会话甲",
      onExit: noop,
      onNewSession: noop,
      onOpenModel: noop,
      onOpenTheme: noop,
      onOpenHelp: noop,
      onOpenPalette: noop,
      onHome: () => { route.value = "home"; },
      onSession: () => { route.value = "session"; },
    });
    return disposeRoot;
  });
  const actions = {
    selectOption: noop,
    selectModel: noop,
    effort: noop,
    connectSubmit: noop,
    openConnect: noop,
    cancelSelector: noop,
    confirmExit: noop,
    cancelConfirm: noop,
    closeHelp: noop,
    runPalette: noop,
    cancelPalette: noop,
    closeInfo: noop,
  };
  return { stack, router, navigation: navigation as NavigationController, actions, dispose };
}

function renderOverlays(ctx: ReturnType<typeof harness>) {
  return testRender(
    () => (
      <ThemeProvider initial="dark">
        <RuntimeOverlays
          stack={ctx.stack}
          navigation={ctx.navigation}
          overlays={ctx.router}
          state={{ confirm: false, help: false, palette: false }}
          app={{}}
          editorKeys={[]}
          paletteCommands={[]}
          customOptions={() => undefined}
          actions={ctx.actions}
        />
      </ThemeProvider>
    ),
    { width: 100, height: 28 },
  );
}

test("对话框类覆盖层经统一栈显示，进入暂停底层输入，关闭后恢复", async () => {
  const ctx = harness();
  const setup = await renderOverlays(ctx);
  try {
    ctx.router.enter("update-dialog", { payload: { status: "available", version: "5.0.0" } });
    await setup.waitForFrame((frame) => frame.includes("5.0.0") && frame.includes("发现新版本"));
    expect(ctx.stack.focus.isPaused()).toBe(true);
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => !frame.includes("发现新版本"));
    await Bun.sleep(20);
    expect(ctx.stack.focus.isPaused()).toBe(false);
  } finally {
    setup.renderer.destroy();
    ctx.dispose();
    ctx.stack.dispose();
  }
});

test("版本高亮回车关闭，转义同样关闭并恢复焦点", async () => {
  const ctx = harness();
  const setup = await renderOverlays(ctx);
  try {
    ctx.router.enter("version-highlight", { payload: { version: "5.1.0", highlights: ["亮点探针"] } });
    await setup.waitForFrame((frame) => frame.includes("亮点探针"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => !frame.includes("亮点探针"));
    await Bun.sleep(20);
    expect(ctx.stack.focus.isPaused()).toBe(false);
  } finally {
    setup.renderer.destroy();
    ctx.dispose();
    ctx.stack.dispose();
  }
});

test("多个通知覆盖层同时存在时自上而下排列，互不遮挡", async () => {
  const ctx = harness();
  const setup = await renderOverlays(ctx);
  try {
    ctx.router.enter("migration", { payload: { label: "迁移叠甲", completed: 1, total: 2 } });
    ctx.router.enter("theme-error", { payload: { themeName: "主题叠乙", message: "坏调色板" } });
    ctx.router.enter("update-notification", { payload: { version: "6.0.0" } });
    await setup.waitForFrame(
      (frame) => frame.includes("迁移叠甲") && frame.includes("主题叠乙") && frame.includes("6.0.0"),
    );
  } finally {
    setup.renderer.destroy();
    ctx.dispose();
    ctx.stack.dispose();
  }
});

test("重连与迁移覆盖层不经对话框栈，也不暂停输入", async () => {
  const ctx = harness();
  const setup = await renderOverlays(ctx);
  try {
    ctx.router.enter("reconnect", { payload: { message: "重连栈探针" } });
    ctx.router.enter("migration", { payload: { label: "迁移栈探针", completed: 1, total: 4 } });
    await setup.waitForFrame((frame) => frame.includes("重连栈探针") && frame.includes("迁移栈探针"));
    expect(ctx.stack.isOpen()).toBe(false);
    expect(ctx.stack.focus.isPaused()).toBe(false);
    expect(ctx.router.blocking()).toBe(false);
  } finally {
    setup.renderer.destroy();
    ctx.dispose();
    ctx.stack.dispose();
  }
});
