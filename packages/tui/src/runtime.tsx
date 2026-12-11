import { CliRenderer, CliRenderEvents } from "@opentui/core";
import { render as openTuiRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { createApprovalUiChannel } from "./approval-ui";
import type { EditorHandle } from "./components/editor";
import { resolveDualMode } from "./dual-mode";
import { createOscBridge, createOscReporter } from "./osc";
import { resizeSequence } from "./pty";
import {
  createTuiSubmitHandler,
  createZetaAppElement,
  renderTuiWithBackend,
  renderTuiWithBackendApp,
  subscribeHostResize,
} from "./runtime-render";
import { createAgentSignals } from "./signal";
import type { AgentSignals } from "./signal";
import type { AgentUsageTelemetry } from "./telemetry-types";
import type { RuntimeMessage, RuntimeModelOption, RuntimeTuiHandle, RuntimeTuiOptions } from "./runtime-types";
import { createUsageTracker, initialTelemetry } from "./usage";

export type { RuntimeMessage, RuntimeTuiHandle, RuntimeTuiOptions, RuntimeResources, RuntimeModelOption, ShellCommandFn, ShellRunResult, PromptPart } from "./runtime-types";
export { ZetaFrame, type ZetaFrameProps, type ZetaAppProps } from "./runtime-ui";
export { ZetaApp } from "./runtime-app";
export { createTuiSubmitHandler, createZetaAppElement, subscribeHostResize } from "./runtime-render";
export type { ZetaAppDeps } from "./runtime-render";

export async function renderTui(options: RuntimeTuiOptions = {}): Promise<RuntimeTuiHandle> {
  if (options.backend !== undefined) {
    return typeof options.backend.renderApp === "function"
      ? renderTuiWithBackendApp(options, options.backend)
      : renderTuiWithBackend(options, options.backend);
  }
  const screenMode = resolveDualMode(options.mode).screenMode;
  const renderer = new CliRenderer(
    process.stdin,
    process.stdout,
    process.stdout.columns || 80,
    process.stdout.rows || 24,
    {
      screenMode,
      exitOnCtrlC: false,
      useMouse: true,
      clearOnShutdown: false,
      useKittyKeyboard: { disambiguate: true, alternateKeys: true },
    },
  );
  // 关键：构造函数不会进入备用屏/原始模式，必须显式 setupTerminal。
  try {
    await renderer.setupTerminal();
  } catch (error) {
    renderer.destroy();
    await renderer.closed.catch(() => {});
    throw error;
  }

  let resolveClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  let push: (message: RuntimeMessage) => void = () => {};
  let editorHandle: EditorHandle | undefined;
  let destroyed = false;
  // 原生终端与渲染器尺寸变化都上报 xterm window-change；尺寸优先取渲染器接受值，stdout 兜底。
  const reportResize = (width?: number, height?: number): void => {
    if (destroyed) return;
    process.stdout.write(resizeSequence({
      width: width || process.stdout.columns || 80,
      height: height || process.stdout.rows || 24,
    }));
  };
  const reportResizeFromRenderer = (): void =>
    reportResize(renderer.terminalWidth, renderer.terminalHeight);
  renderer.on(CliRenderEvents.RESIZE, reportResizeFromRenderer);
  // ConPTY 在部分平台只触发 SIGWINCH，不派发 RESIZE；此时宿主 PTY 尺寸先于渲染器更新。
  // T-18：订阅/退订同一函数引用（匿名回调无法 off，曾致 destroy 后残留）。
  const offHostResize = subscribeHostResize(reportResize);
  // 响应式模型状态：宿主拉取 /v1/models 后经 handle.setModelOptions/setModel 刷新 UI。
  const [modelList, setModelList] = createSignal<readonly RuntimeModelOption[]>([]);
  const [currentModel, setCurrentModel] = createSignal<string | undefined>(options.model);
  const [keyBindings, setKeyBindings] = createSignal(options.keyBindings ?? []);

  // 真实遥测：分支/会话/定价来自宿主，token/成本由 agent 的 message_end usage 事件累计。
  const [telemetry, setTelemetry] = createSignal<AgentUsageTelemetry | undefined>(undefined);
  const baseTelemetry = initialTelemetry({
    ...options.telemetry,
    cwd: options.telemetry?.cwd ?? options.cwd,
  });
  const tracker = createUsageTracker({
    pricing: baseTelemetry.pricing,
    initialUsage: baseTelemetry.initialUsage,
  });
  const publishUsage = (): void => {
    const snapshot = tracker.snapshot();
    setTelemetry({
      ...baseTelemetry,
      metrics: snapshot.metrics,
      usedTokens: snapshot.usedTokens,
    });
  };
  publishUsage();
  const releaseUsage = options.source?.subscribe((event) => {
    // tracker 只在 message_end 记账；其他事件不触发无谓的 footer 重绘。
    if (event.type !== "message_end") return;
    tracker.consume(event);
    publishUsage();
  });

  const signals: AgentSignals | undefined = options.source
    ? createAgentSignals(options.source)
    : undefined;
  const osc = createOscReporter((sequence) => process.stdout.write(sequence));
  const releaseOsc = signals
    ? createOscBridge(signals, (sequence) => process.stdout.write(sequence))
    : undefined;

  const onSubmit = createTuiSubmitHandler(options);
  const approvalUi = options.approvalUi ?? createApprovalUiChannel();

  const cleanup = (): void => {
    if (destroyed) return;
    destroyed = true;
    renderer.off(CliRenderEvents.RESIZE, reportResizeFromRenderer);
    offHostResize();
    releaseUsage?.();
    releaseOsc?.();
    signals?.dispose();
    resolveClosed();
  };

  const exit = (): void => {
    if (destroyed) return;
    cleanup();
    renderer.destroy();
  };

  // 渲染器自行关闭（原生会话失败/退出信号）时也走同一收尾路径，
  // 避免宿主 waitForExit() 永久挂起。
  void renderer.closed.then(cleanup, cleanup);

  const appElement = createZetaAppElement(options, {
    onPush: (sink) => { push = sink; },
    onEditorHandle: (handle) => { editorHandle = handle; },
    approvalUi,
    onSubmit,
    onExit: () => {
      options.onExit?.();
      exit();
    },
    modelList,
    currentModel,
    telemetry,
    keyBindings,
    reporter: osc,
  });
  try {
    await openTuiRender(appElement, renderer);
  } catch (error) {
    exit();
    await renderer.closed.catch(() => {});
    throw error;
  }

  return {
    approvalUi,
    appendMessage(message) {
      push(message);
    },
    setModels(models) {
      setModelList(models.map((value) => ({ value })));
    },
    setModelOptions(options) {
      setModelList(options);
    },
    setModel(model) {
      setCurrentModel(model);
    },
    setKeyBindings(bindings) {
      setKeyBindings(bindings);
    },
    waitForExit() {
      return closed;
    },
    restoreDraft(text) {
      if ((editorHandle?.value() ?? "").trim().length === 0) editorHandle?.setValue(text);
    },
    getSignals() {
      return signals;
    },
    async destroy() {
      exit();
      await closed;
      await renderer.closed;
    },
  };
}
