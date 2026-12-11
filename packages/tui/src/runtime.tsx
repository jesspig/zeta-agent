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
  const offHostResize = subscribeHostResize(reportResize);
  const [modelList, setModelList] = createSignal<readonly RuntimeModelOption[]>([]);
  const [currentModel, setCurrentModel] = createSignal<string | undefined>(options.model);
  const [keyBindings, setKeyBindings] = createSignal(options.keyBindings ?? []);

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
