import { encodeControlFrame, type ControlAction } from "@zeta-agent/agent";
import { createSignal } from "solid-js";
import { createApprovalUiChannel } from "./approval-ui";
import type { ApprovalUiChannel } from "./approval-ui";
import type { BackendSize, RendererBackend } from "./backend";
import type { EditorHandle, SubmitMode } from "./components/editor";
import { contextBudget } from "./hud";
import { createMetricsSampler, renderDebugHud } from "./debug-hud";
import { resolveDualMode } from "./dual-mode";
import { createOscReporter, type OscReporter } from "./osc";
import { OscProvider } from "./osc-context";
import { ZetaApp } from "./runtime-app";
import { messageLine } from "./runtime-ui";
import { createReactiveKeymap, isImeCompositionKey, resolveKittyCombo, type KeyBinding } from "./keymap";
import { ThemeProvider } from "./theme-context";
import type { AgentUsageTelemetry } from "./telemetry-types";
import type { RuntimeMessage, RuntimeModelOption, RuntimeTuiHandle, RuntimeTuiOptions } from "./runtime-types";

export function createTuiSubmitHandler(options: RuntimeTuiOptions) {
  return (text: string, mode?: SubmitMode): boolean | void | Promise<boolean | void> => {
    if (options.commands && text.startsWith("/")) return options.commands(text);
    if (options.onSubmit === undefined) return false;
    return options.onSubmit(text, mode) ?? true;
  };
}

export interface ZetaAppDeps {
  readonly onPush: (sink: (message: RuntimeMessage) => void) => void;
  readonly onEditorHandle: (handle: EditorHandle) => void;
  readonly approvalUi: ApprovalUiChannel;
  readonly onSubmit: ReturnType<typeof createTuiSubmitHandler>;
  readonly onExit: () => void;
  readonly modelList: () => readonly RuntimeModelOption[];
  readonly currentModel: () => string | undefined;
  readonly telemetry: () => AgentUsageTelemetry | undefined;
  readonly keyBindings: () => readonly KeyBinding[];
  readonly reporter: OscReporter;
}

/**
 * native 与可注入 backend 共用的完整 App 工厂。
 * 七槽位、三层键位热更新、审批覆盖层与遥测都在 ZetaApp 内，backend 只负责终端 I/O。
 */
export function createZetaAppElement(options: RuntimeTuiOptions, deps: ZetaAppDeps): () => unknown {
  return () => (
    <ThemeProvider initial={options.theme ?? "dark"}>
      <OscProvider reporter={deps.reporter}>
        <ZetaApp
          title={options.title ?? "zeta"}
          messages={options.messages ?? []}
          source={options.source}
          onPush={deps.onPush}
          onSubmit={deps.onSubmit}
          onSubmitError={options.onSubmitError}
          onEditorHandle={deps.onEditorHandle}
          onCommand={options.onCommand}
          onAbort={options.onAbort}
          commandList={options.commandList}
          commandCatalog={options.commandCatalog}
          plugins={options.plugins}
          cwd={options.cwd}
          model={options.model}
          models={options.models}
          modelList={deps.modelList()}
          currentModel={deps.currentModel()}
          reasoningEffort={options.reasoningEffort}
          onEffortChange={options.onEffortChange}
          onNewSession={options.onNewSession}
          onConnect={options.onConnect}
          connection={options.connection}
          onModelChange={options.onModelChange}
          provider={options.provider}
          resources={options.resources}
          theme={options.theme}
          telemetry={deps.telemetry()}
          keyBindings={deps.keyBindings()}
          approvalUi={deps.approvalUi}
          onExit={deps.onExit}
        />
      </OscProvider>
    </ThemeProvider>
  );
}

const CONTROL_ACTIONS: ReadonlySet<string> = new Set<ControlAction>([
  "prompt", "continue", "steer", "followUp", "abort", "reset",
]);

/** 注入 backend 时由它接管完整生命周期：不再创建默认原生渲染器。 */
export async function renderTuiWithBackend(
  options: RuntimeTuiOptions,
  backend: RendererBackend,
): Promise<RuntimeTuiHandle> {
  const keymap = createReactiveKeymap({ bindings: options.keyBindings });
  const approvalUi = options.approvalUi ?? createApprovalUiChannel();
  let size: BackendSize = {
    width: process.stdout.columns || 80,
    height: process.stdout.rows || 24,
  };
  const messages: RuntimeMessage[] = [...(options.messages ?? [])];
  let resolveClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  let destroyed = false;

  const sampler = createMetricsSampler();
  const hudText = options.debugHud === undefined ? undefined : (): string =>
    renderDebugHud(
      contextBudget(messages.length, options.debugHud?.contextLimit ?? 100),
      sampler.snapshot(),
    );
  let lastTick = performance.now();
  const lagTimer: ReturnType<typeof setInterval> | undefined =
    options.debugHud === undefined
      ? undefined
      : setInterval(() => {
          const now = performance.now();
          sampler.sample({ eventLoopLagMs: Math.max(0, now - lastTick - 50) });
          lastTick = now;
        }, 50);

  const renderFrame = (): void => {
    const started = performance.now();
    backend.render({
      width: size.width,
      height: size.height,
      lines: messages.map(messageLine),
      ...(hudText === undefined ? {} : { hud: hudText() }),
    });
    sampler.sample({ frameMs: performance.now() - started });
  };

  await backend.mount({
    ...size,
    screenMode: resolveDualMode(options.mode).screenMode,
    useKittyKeyboard: true,
  });
  const offEvent = backend.event((event) => {
    if (destroyed) return;
    if (event.type === "resize") {
      size = event.size;
      renderFrame();
      return;
    }
    if (event.type === "paste") {
      void options.onSubmit?.(event.text);
      return;
    }
    if (event.key.eventType === "release" || event.key.defaultPrevented) return;
    if (isImeCompositionKey(event.key)) return;
    const action = keymap.resolve(resolveKittyCombo(event.key))?.action;
    if (action === undefined) return;
    if (action === "exit") {
      event.key.preventDefault();
      event.key.stopPropagation();
      options.onExit?.();
      resolveClosed();
      return;
    }
    if (action === "confirm") {
      event.key.preventDefault();
      if (approvalUi.pending() !== undefined) approvalUi.respond("allowed-once");
      return;
    }
    if (action === "copy-selection") {
      event.key.preventDefault();
      backend.clipboard.copy(messages.map((message) => String(message.content)).join("\n"));
      return;
    }
    if (CONTROL_ACTIONS.has(action)) {
      event.key.preventDefault();
      const controlAction = action as ControlAction;
      if (options.protocol !== undefined) {
        void options.protocol.control.dispatch(encodeControlFrame({ action: controlAction }));
      } else if (controlAction === "abort") {
        options.onAbort?.();
      }
    }
  });
  renderFrame();

  return {
    approvalUi,
    appendMessage(message) {
      messages.push(message);
      renderFrame();
    },
    setModels() {},
    setModelOptions() {},
    setModel() {},
    setKeyBindings(bindings) {
      keymap.setBindings(bindings);
    },
    waitForExit() {
      return closed;
    },
    getSignals() {
      return undefined;
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      if (lagTimer !== undefined) clearInterval(lagTimer);
      offEvent();
      backend.destroy();
      resolveClosed();
    },
  };
}

/** 自定义后端实现 renderApp 时，与 native 共用同一个完整 App 工厂。 */
export async function renderTuiWithBackendApp(
  options: RuntimeTuiOptions,
  backend: RendererBackend,
): Promise<RuntimeTuiHandle> {
  const renderApp = backend.renderApp;
  if (renderApp === undefined) return renderTuiWithBackend(options, backend);
  const approvalUi = options.approvalUi ?? createApprovalUiChannel();
  const [modelList, setModelList] = createSignal<readonly RuntimeModelOption[]>([]);
  const [currentModel, setCurrentModel] = createSignal<string | undefined>(options.model);
  const [keyBindings, setKeyBindings] = createSignal(options.keyBindings ?? []);
  let push: (message: RuntimeMessage) => void = () => {};
  let editorHandle: EditorHandle | undefined;
  const appElement = createZetaAppElement(options, {
    onPush: (sink) => { push = sink; },
    onEditorHandle: (handle) => { editorHandle = handle; },
    approvalUi,
    onSubmit: createTuiSubmitHandler(options),
    onExit: () => options.onExit?.(),
    modelList,
    currentModel,
    telemetry: () => options.telemetry,
    keyBindings,
    reporter: createOscReporter((sequence) => process.stdout.write(sequence)),
  });
  const handle = await renderApp.call(backend, appElement, {
    width: process.stdout.columns || 80,
    height: process.stdout.rows || 24,
    screenMode: resolveDualMode(options.mode).screenMode,
    useKittyKeyboard: true,
  });
  return {
    approvalUi,
    appendMessage(message) {
      push(message);
    },
    setModels(models) {
      setModelList(models.map((value) => ({ value })));
    },
    setModelOptions(next) {
      setModelList(next);
    },
    setModel(model) {
      setCurrentModel(model);
    },
    setKeyBindings(bindings) {
      setKeyBindings(bindings);
    },
    restoreDraft(text) {
      if ((editorHandle?.value() ?? "").trim().length === 0) editorHandle?.setValue(text);
    },
    waitForExit() {
      return handle.waitForExit();
    },
    getSignals() {
      return undefined;
    },
    destroy() {
      return handle.destroy();
    },
  };
}

/**
 * 宿主 SIGWINCH 订阅（T-18）：注册/退订使用同一函数引用，destroy 后无 listener
 * 残留。ConPTY 在部分平台只触发 SIGWINCH 不派发 RESIZE——宿主 PTY 尺寸先于
 * 渲染器更新时由该订阅上报。返回退订函数；多实例各自持有，互不影响。
 */
export function subscribeHostResize(
  reportResize: (width?: number, height?: number) => void
): () => void {
  const reportResizeFromHost = (): void =>
    reportResize(process.stdout.columns, process.stdout.rows);
  process.on("SIGWINCH", reportResizeFromHost);
  return () => process.off("SIGWINCH", reportResizeFromHost);
}
