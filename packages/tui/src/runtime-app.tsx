import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import type { Command } from "./command-palette";
import { RuntimeOverlays } from "./runtime-overlays";
import { createDialogStack } from "./components/dialog-stack";
import { createOverlayRouter } from "./overlay-routing";
import { TabBar } from "./components/tab-bar";
import { Sidebar } from "./components/sidebar";
import { RightPanel } from "./components/right-panel";
import { createRuntimeNavigation } from "./runtime-navigation";
import type { SelectOption } from "./components/selectors/selectors";
import type { SelectorKind } from "./components/selector-overlay";
import { createFollowUpQueue, type EditorHandle, type SubmitMode } from "./components/editor";
import { createDraftController, type DraftSnapshot } from "./draft-store";
import { Transcript } from "./components/transcript";
import { ViewportLayout } from "./components/layout-view";
import { createZetaCommands, type ZetaCommandDeps } from "./runtime-commands";
import { createKeymapRuntime } from "./runtime-keymap";
import { buildSlashCatalog } from "./slash-commands";
import { resolveSlashCapabilities, runLocalSlashCommand } from "./runtime-local-commands";
import { dispatchTranscriptAction, type TranscriptActionsHandle } from "./transcript-commands";
import { messageLine, EDITOR_HELP_KEYS, HomeHero, ZetaFrame } from "./runtime-ui";
import type { ZetaAppProps } from "./runtime-ui";
import type { RuntimeMessage, TuiThemeName } from "./runtime-types";
import { createAgentSignals } from "./signal";
import { platformDefaults } from "./platform";
import type { EventSource } from "./signal";
import type { SlashCommand } from "./slash";
import { createReactiveSlotHost } from "./slots-reactive";
import type { ZetaNativeSlots } from "./slots-native";
import { useTheme } from "./theme-context";
import { createAttachmentDegradedNotice, createRuntimeFeedback } from "./runtime-feedback";
import { createRuntimeLocalHost } from "./runtime-local-host";
import { buildPaletteCommands } from "./runtime-palette";
import { createInterruptRetrieval } from "./runtime-interrupt";
import { RuntimeDock } from "./runtime-dock";
import { RuntimeTranscript } from "./runtime-transcript";
import { createRuntimeTerminal, TerminalPanel } from "./runtime-terminal";
import type { TerminalSession } from "./components/terminal-view";
import { runSelectorOption } from "./runtime-selector-actions";
import { toastFromError } from "./toast";
import { buildInfoLines } from "./info-view";
import type { InfoLine } from "./components/info-dialog";
import { ToastView } from "./components/toast";

export function ZetaApp(props: ZetaAppProps) {
  const theme = useTheme();
  const [lines, setLines] = createSignal<readonly RuntimeMessage[]>(props.messages);
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [overlayOpen, setOverlayOpen] = createSignal(false);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [, setThemeName] = createSignal<TuiThemeName>(props.theme ?? "dark");
  const [activeModel, setActiveModel] = createSignal<string | undefined>(props.model);
  const [pickedModel, setPickedModel] = createSignal<string | undefined>(undefined);
  const effectiveModel = () => pickedModel() ?? props.currentModel ?? activeModel() ?? props.model;
  const [effort, setEffort] = createSignal<string | undefined>(props.reasoningEffort);
  const [resetKey, setResetKey] = createSignal(0);
  const [sessionEpoch, setSessionEpoch] = createSignal(0);
  const [editorHandle, setEditorHandle] = createSignal<EditorHandle | undefined>(undefined);
  const [editorMountSeq, setEditorMountSeq] = createSignal(0);
  const [pendingRestore, setPendingRestore] = createSignal<DraftSnapshot | undefined>(undefined);
  let seqAtApproval = -1;
  const sharedFollowUps = createFollowUpQueue();
  const approvalPending = () => props.approvalUi?.pending() !== undefined;
  const [selectorOpen, setSelectorOpen] = createSignal<SelectorKind | undefined>(undefined);
  const [route, setRoute] = createSignal<"home" | "session">(props.messages.length > 0 ? "session" : "home");
  const [infoView, setInfoView] = createSignal<"status" | "debug" | "usage" | undefined>(undefined);
  const [terminalSession, setTerminalSession] = createSignal<TerminalSession | undefined>(undefined);
  const isHome = () => route() === "home";
  const dialogStack = createDialogStack();
  const overlayRouter = createOverlayRouter({ route: () => route() });
  createEffect(() => overlayRouter.syncRoute());
  const dialogOpen = (): boolean =>
    selectorOpen() !== undefined ||
    overlayOpen() ||
    helpOpen() ||
    paletteOpen() ||
    infoView() !== undefined ||
    transcriptOverlayOpen() ||
    navigation.tabMenu() !== undefined ||
    overlayRouter.blocking();
  onCleanup(() => { dialogStack.dispose(); overlayRouter.dispose(); });
  const renderer = useRenderer();
  const feedback = createRuntimeFeedback({ renderer, notifications: props.notifications });
  const { notifier, toasts } = feedback;
  const slotHost = createReactiveSlotHost<ZetaNativeSlots>(renderer);
  const BoundSlot = slotHost.BoundSlot;
  createEffect(() => {
    slotHost.apply(props.plugins ?? []);
  });
  onCleanup(() => slotHost.dispose());
  const [status, setStatus] = createSignal<"idle" | "streaming" | "tool">("idle");
  const draftKey = () => (isHome() ? "home" : `session-${sessionEpoch()}`);
  const dimensions = useTerminalDimensions();
  const homeCentered = () => isHome() && dimensions().height >= 18;
  const [editorText, setEditorText] = createSignal("");
  const [timelineLength, setTimelineLength] = createSignal(0);
  const [transcriptActions, setTranscriptActions] = createSignal<TranscriptActionsHandle | undefined>(undefined);
  const [findOpen, setFindOpen] = createSignal(false);
  const [transcriptOverlayOpen, setTranscriptOverlayOpen] = createSignal(false);
  const [completionOpen, setCompletionOpen] = createSignal(false);
  createEffect(on(findOpen, (open) => { (open ? editorHandle()?.blur : editorHandle()?.focus)?.(); }));


  // 最近一次运行错误：完成提醒据此区分成功与失败；由根层在结算后清除。
  let agentSignals: ReturnType<typeof createAgentSignals> | undefined;
  if (props.source !== undefined) {
    const signals = createAgentSignals(props.source);
    agentSignals = signals;
    onMount(() => {
      const off = signals.status.subscribe((value) => setStatus(value));
      const offTimeline = signals.timeline.subscribe((value) => {
        setTimelineLength(value.entries.length);
        if (value.entries.length > 0) setRoute("session");
      });
      onCleanup(() => {
        off();
        offTimeline();
        signals.dispose();
      });
    });
  }

  const slashCapabilities = () => resolveSlashCapabilities(!isHome(), props.connection?.url !== undefined);

  const catalog = createMemo(() => buildSlashCatalog(slashCapabilities(), props.commandCatalog));

  const paletteCommands = (): readonly Command[] =>
    buildPaletteCommands({ catalog, hostCommands: props.commandList, kernel: runtimeKeymap.kernel });
  const modelLabel = () => effectiveModel();
  const handleSelectOption = (option: SelectOption): void => {
    const openedKind = selectorOpen();
    if (openedKind === undefined) return;
    setSelectorOpen(undefined);
    runSelectorOption({
      kind: openedKind,
      value: option.value,
      drafts,
      navigation,
      editorText: () => editorText(),
      draftKey,
      restoreDraft: setPendingRestore,
      theme,
      setThemeName,
      setActiveModel,
      setPickedModel,
      onModelChange: props.onModelChange,
      connect: () => setSelectorOpen("connect"),
    });
  };

  props.onPush((message) => {
    const stamped =
      message.role === "notice" && message.atEntryIndex === undefined
        ? { ...message, atEntryIndex: timelineLength(), homePhase: route() === "home" }
        : message;
    setLines((current) => [...current, stamped]);
    if (message.role !== "notice") setRoute("session");
  });

  const notify = (text: string): void => {
    setLines((current) => [
      ...current,
      { role: "notice", content: text, atEntryIndex: timelineLength(), homePhase: route() === "home" },
    ]);
  };
  const onAttachmentDegraded = createAttachmentDegradedNotice({ onDegraded: props.onAttachmentDegraded, notify });

  const drafts = createDraftController({
    draftKey,
    editorText: () => editorText(),
    editorHandle: () => editorHandle(),
    editorMountSeq: () => editorMountSeq(),
    pendingRestore: () => pendingRestore(),
    setPendingRestore: (s) => setPendingRestore(s),
    notify,
    openSelector: (kind) => setSelectorOpen(kind),
  });
  createEffect(on(approvalPending, (now, prev) => {
    if (now && !prev) {
      seqAtApproval = editorMountSeq();
      const request = props.approvalUi?.pending();
      notifier.handle({
        type: "permission",
        requestId: request?.requestId ?? "permission",
        title: request === undefined ? undefined : `需要权限：${request.tool}`,
      });
    }
    if (prev === true && !now) {
      const snap = drafts.store.load(draftKey());
      if (snap === undefined) return;
      const h = editorHandle();
      if (h !== undefined && editorMountSeq() > seqAtApproval) {
        h.setValue(snap.text);
        h.restoreAttachments?.(snap.attachments);
      }
    }
  }));

  const runLocalCommand = (input: string): boolean =>
    runLocalSlashCommand(input, createRuntimeLocalHost({
      props,
      notify,
      drafts,
      navigation,
      theme,
      transcriptActions,
      set: {
        lines: setLines,
        resetKey: setResetKey,
        sessionEpoch: setSessionEpoch,
        themeName: setThemeName,
        selector: setSelectorOpen,
        info: setInfoView,
        help: setHelpOpen,
        activeModel: setActiveModel,
        pickedModel: setPickedModel,
      },
    }));

  const submit = async (text: string, mode?: SubmitMode): Promise<boolean> => {
    const value = text.trim();
    if (value.length === 0) return false;
    if (value.startsWith("/")) {
      if (runLocalCommand(value)) return true;
      if (props.onCommand !== undefined) {
        const handled = (await props.onCommand(value)) !== false;
        if (handled) setRoute("session");
        return handled;
      }
      notify(`未知命令：${value}（/help 查看可用命令）`);
      return false;
    }
    if (props.onSubmit === undefined) return false;
    const accepted = (await props.onSubmit(value, mode)) !== false;
    if (accepted) {
      setRoute("session");
      if (mode !== "follow-up") retrieval.record(value, timelineLength());
    }
    return accepted;
  };

  const navigation = createRuntimeNavigation({
    dimensions, isHome, sessionEpoch, cwd: () => props.cwd,
    connectionOpen: () => props.connection?.url !== undefined,
    exitEnabled: () => editorText().trim().length === 0,
    submit, setSelectorOpen, setHelpOpen, setRoute,
    togglePalette: () => setPaletteOpen((open) => !open),
    onExit: () => props.onExit(),
  });
  // 会话从运行态回到空闲时提醒一次；成功与中断共用完成音，失败分类尚未从事件源暴露到根层。
  createEffect(on(status, (now, prev) => {
    if (prev === undefined || prev === "idle" || now !== "idle") return;
    const tabs = navigation.tabState();
    const title = tabs.tabs.find((tab) => tab.id === tabs.activeId)?.title ?? props.title;
    const error = agentSignals?.runError();
    agentSignals?.runError.set(null);
    if (error !== null && error !== undefined) {
      notifier.handle({ type: "session", status: "failed", title, error });
      toasts.push(toastFromError(error, { title: "会话失败" }));
      return;
    }
    notifier.handle({ type: "session", status: "success", title });
  }));
  // 终端聚焦时，输入类按键（含 ctrl+c）属于终端程序。
  const retrieval = createInterruptRetrieval({
    abort: () => props.onAbort?.(),
    editorText: () => editorText(),
    queuedFollowUps: () => sharedFollowUps.size(),
    timelineLength: () => timelineLength(),
    restorePrompt: (prompt) => { editorHandle()?.setValue(prompt); },
  });
  const terminalFocused = (): boolean =>
    navigation.panelState().kind === "terminal" && navigation.panelState().focus === "right";
  const zetaDeps: ZetaCommandDeps = {
    onExit: () => props.onExit(),
    exitEnabled: () => editorText().trim().length === 0,
    submitNewSession: () => { void submit("/new"); },
    openModelSelector: () => setSelectorOpen("model"),
    openThemeSelector: () => setSelectorOpen("theme"),
    openHelp: () => setHelpOpen(true),
  };
  const runtimeKeymap = createKeymapRuntime({
    renderer,
    commands: [...createZetaCommands(zetaDeps).list(), ...navigation.feature.tuiCommands],
    keyBindings: () => props.keyBindings ?? [],
    navigation,
    editorText: () => editorText(),
    editor: () => editorHandle(),
    transcript: () => transcriptActions(),
    onExit: () => props.onExit(),
    toggleOverlay: () => setOverlayOpen((open) => !open),
    togglePalette: () => setPaletteOpen((open) => !open),
    toggleModelSelector: () => setSelectorOpen((kind) => (kind === "model" ? undefined : "model")),
    openThemeSelector: () => setSelectorOpen("theme"),
    closeHelp: () => setHelpOpen(false),
    closeOverlay: () => setOverlayOpen(false),
    isHelpOpen: () => helpOpen(),
    isOverlayOpen: () => overlayOpen(),
    isInfoOpen: () => infoView() !== undefined,
    isTerminalFocused: terminalFocused,
    isCompletionOpen: () => completionOpen(),
    closeInfo: () => setInfoView(undefined),
    noteKey: (combo) => navigation.noteKey(combo),
    keymapConfig: props.keymapConfig,
  });
  onCleanup(() => runtimeKeymap.dispose());
  // 终端面板：会话生命周期、焦点隔离与视图都在 runtime-terminal。
  const terminal = createRuntimeTerminal({
    injected: props.terminalSession,
    panel: () => navigation.panelState(),
    editorHandle: () => editorHandle(),
    input: runtimeKeymap.kernel.focus,
    focused: terminalFocused,
  });
  // 信息视图内容来自运行时真实状态：没有数据源的字段不列。
  const infoLines = (): readonly InfoLine[] => {
    const view = infoView();
    if (view === undefined) return [];
    const kernel = runtimeKeymap.kernel;
    const leader = kernel.config.leader;
    return buildInfoLines({
      view,
      model: effectiveModel(),
      provider: props.provider,
      cwd: props.cwd,
      connectionUrl: props.connection?.url,
      status: status(),
      route: route(),
      tabCount: navigation.tabState().tabs.length,
      width: dimensions().width,
      height: dimensions().height,
      hasSource: props.source !== undefined,
      layers: kernel.layers.layers().length,
      commands: kernel.commands.all().length,
      mode: kernel.modes.current(),
      leader: leader === null ? "禁用" : typeof leader === "string" ? leader : leader.name,
      telemetry: props.telemetry,
    });
  };
  // 对话框打开时压入模态作用域、暂停托管输入并压入 dialog 命名模式（基础键位层失效）；
  // 关闭后恢复原焦点与基础模式。
  createEffect(on(dialogOpen, (open) => {
    if (!open) return;
    onCleanup(runtimeKeymap.kernel.pushModal({ id: "dialog" }));
    onCleanup(runtimeKeymap.kernel.pushMode("dialog"));
  }));
  return (
    <>
      { }
      <BoundSlot name="header" mode="replace">
        <text> </text>
      </BoundSlot>
      <box
        flexDirection="column"
        width="100%"
        flexGrow={1}
        minHeight={0}
        onMouseUp={(event) => {
          if (event.button !== 0 && event.button !== 2) return;
          const mode = platformDefaults().copyMode;
          if (mode === "selection" ? event.button !== 0 : event.button !== 2) return;
          const selection = renderer.getSelection();
          if (selection === null) return;
          const text = selection.getSelectedText();
          if (text.length === 0) return;
          renderer.copyToClipboardOSC52(text);
          renderer.clearSelection();
          event.stopPropagation();
        }}
      >
      <box flexDirection="row" width="100%" flexGrow={homeCentered() ? undefined : 1} height={homeCentered() ? "62%" : undefined} minHeight={0}>
        <box flexGrow={1} minWidth={0} flexDirection="column">
      <Show when={navigation.panelState().presentation !== "fullscreen"}>
        <TabBar {...navigation.tabBarProps()} />
      </Show>
      <ViewportLayout
        transcript={
          <RuntimeTranscript
            BoundSlot={BoundSlot}
            app={props}
            isHome={isHome}
            lines={lines}
            resetKey={resetKey}
            editorHandle={() => editorHandle()}
            setTranscriptActions={setTranscriptActions}
            setFindOpen={setFindOpen}
            setTranscriptOverlayOpen={setTranscriptOverlayOpen}
          />
        }
        dock={
          <RuntimeDock
            app={props}
            BoundSlot={BoundSlot}
            isHome={isHome}
            approvalPending={approvalPending}
            selectorOpen={selectorOpen}
            paletteOpen={paletteOpen}
            overlayOpen={overlayOpen}
            helpOpen={helpOpen}
            infoView={infoView}
            dialogOpen={dialogOpen}
            findOpen={findOpen}
            terminalFocused={terminal.focused}
            onInterrupt={() => retrieval.interrupt()}
            onCompletionStateChange={setCompletionOpen}
            dimensions={dimensions}
            catalog={catalog}
            sharedFollowUps={sharedFollowUps}
            notify={notify}
            drafts={drafts}
            status={status}
            modelLabel={modelLabel}
            effort={effort}
            managedInput={runtimeKeymap.kernel.focus}
            effectiveModel={effectiveModel}
            setEditorText={setEditorText}
            submit={submit}
            setRoute={setRoute}
            toasts={toasts}
            setEditorHandle={setEditorHandle}
            bumpEditorMount={() => setEditorMountSeq((s) => s + 1)}
            pendingRestore={pendingRestore}
            clearPendingRestore={() => setPendingRestore(undefined)}
            draftKey={draftKey}
            footerHints={() => navigation.footerHints()}
            onAttachmentDegraded={onAttachmentDegraded}
          />
        }
      />
        </box>
        <Sidebar {...navigation.sidebarProps()} />
        <RightPanel
          {...navigation.rightPanelProps()}
          terminal={
            <TerminalPanel
              session={terminal.session()}
              focused={terminal.focused()}
              width={Math.max(10, navigation.panelState().width - 2)}
              height={Math.max(3, dimensions().height - 3)}
            />
          }
        />
      </box>
      </box>
      <BoundSlot name="overlay" mode="replace" />
      <BoundSlot name="overlay" mode="replace" />
        <RuntimeOverlays
          stack={dialogStack}
          navigation={navigation}
          overlays={overlayRouter}
          state={{ selector: selectorOpen(), confirm: overlayOpen(), help: helpOpen(), palette: paletteOpen(), model: effectiveModel(), effort: effort(), info: infoView() === undefined ? undefined : { title: infoView() === "status" ? "服务状态" : infoView() === "usage" ? "用量" : "调试信息", lines: infoLines() } }}
          app={{ models: props.models, modelList: props.modelList, connection: props.connection, reasoningEffort: props.reasoningEffort }}
          editorKeys={EDITOR_HELP_KEYS}
          paletteCommands={paletteCommands()}
          customOptions={(kind) =>
            kind === "stash"
              ? drafts.stashOptions()
              : kind === "queue"
                ? drafts.queueOptions()
                : kind === "sessions"
                  ? navigation.tabState().tabs.map((tab) => ({ value: tab.id, label: tab.title }))
                  : kind === "skills"
                    ? (props.resources?.skills ?? []).map((name) => ({ value: name, label: name }))
                    : undefined
          }
          actions={{
            selectOption: handleSelectOption,
            selectModel: (value) => { setActiveModel(value); setPickedModel(value); setSelectorOpen(undefined); props.onModelChange?.(value); },
            effort: (next) => { setEffort(next); props.onEffortChange?.(next); },
            connectSubmit: (url, key) => { setSelectorOpen(undefined); props.onConnect?.(url, key); },
            openConnect: () => setSelectorOpen("connect"),
            cancelSelector: () => setSelectorOpen(undefined),
            confirmExit: () => { setOverlayOpen(false); props.onExit(); },
            cancelConfirm: () => setOverlayOpen(false),
            closeHelp: () => setHelpOpen(false),
            runPalette: (command) => {
              setPaletteOpen(false);
              // 内核命令优先：应用级命令在任何模式下都经键位内核分发。
              if (runtimeKeymap.kernel.dispatch(command.id) !== false) return;
              if (!navigation.runPaletteCommand(command)) void submit(`/${command.id}`);
            },
            cancelPalette: () => setPaletteOpen(false),
            closeInfo: () => setInfoView(undefined),
          }}
        />
      <ToastView
        snapshot={feedback.toastSnapshot()}
        terminalWidth={dimensions().width}
        hovered={feedback.toastHovered()}
        onHover={(entering) => { feedback.setToastHovered(entering); toasts.hover(entering); }}
        onClick={() => toasts.click()}
      />
    </>
  );
}
