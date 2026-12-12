import { CliRenderEvents } from "@opentui/core";
import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { ApprovalOverlay } from "./approval-ui";
import { FooterBridge } from "./components/footer-bridge";
import type { Command } from "./command-palette";
import { RuntimeOverlays } from "./runtime-overlays";
import { createDialogStack } from "./components/dialog-stack";
import { createOverlayRouter } from "./overlay-routing";
import { TabBar } from "./components/tab-bar";
import { Sidebar } from "./components/sidebar";
import { RightPanel } from "./components/right-panel";
import { FooterHints } from "./components/hint-bar";
import { createRuntimeNavigation } from "./runtime-navigation";
import type { SelectOption } from "./components/selectors/selectors";
import type { SelectorKind } from "./components/selector-overlay";
import { ZetaEditor, createFollowUpQueue, type EditorHandle, type SubmitMode } from "./components/editor";
import { createDraftController, type DraftSnapshot } from "./draft-store";
import { Transcript } from "./components/transcript";
import { ViewportLayout } from "./components/layout-view";
import { createZetaCommands, type ZetaCommandDeps } from "./runtime-commands";
import { createKeymapRuntime } from "./runtime-keymap";
import { availableSlashRows, expandSlashCommands } from "./slash-commands";
import { resolveSlashCapabilities, runLocalSlashCommand } from "./runtime-local-commands";
import { dispatchTranscriptAction, type TranscriptActionsHandle } from "./transcript-commands";
import { messageLine, EDITOR_HELP_KEYS, HomeFooterRow, HomeHero, ZetaFrame } from "./runtime-ui";
import type { ZetaAppProps } from "./runtime-ui";
import type { RuntimeMessage, TuiThemeName } from "./runtime-types";
import { createAgentSignals } from "./signal";
import { platformDefaults } from "./platform";
import type { EventSource } from "./signal";
import type { SlashCommand } from "./slash";
import { createReactiveSlotHost } from "./slots-reactive";
import type { ZetaNativeSlots } from "./slots-native";
import { useTheme } from "./theme-context";
import { createNotifyCenter, DEFAULT_NOTIFY_SETTINGS, type NotifyBackend, type NotifySettings } from "./notify";
import { createToastController, toastFromError } from "./toast";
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
  let degradedNotified = false;
  const approvalPending = () => props.approvalUi?.pending() !== undefined;
  const [selectorOpen, setSelectorOpen] = createSignal<SelectorKind | undefined>(undefined);
  const [route, setRoute] = createSignal<"home" | "session">(props.messages.length > 0 ? "session" : "home");
  const [infoView, setInfoView] = createSignal<"status" | "debug" | undefined>(undefined);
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
  // 终端焦点：只有明确失焦时才发送桌面通知，未知时按规格抑制。
  const [terminalFocused, setTerminalFocused] = createSignal<boolean | undefined>(undefined);
  const onTerminalFocus = (): void => { setTerminalFocused(true); };
  const onTerminalBlur = (): void => { setTerminalFocused(false); };
  renderer.on(CliRenderEvents.FOCUS, onTerminalFocus);
  renderer.on(CliRenderEvents.BLUR, onTerminalBlur);
  onCleanup(() => {
    renderer.off(CliRenderEvents.FOCUS, onTerminalFocus);
    renderer.off(CliRenderEvents.BLUR, onTerminalBlur);
  });
  const notifySettings = (): NotifySettings => ({ ...DEFAULT_NOTIFY_SETTINGS, ...props.notifications });
  // 终端能力降级：桌面通知走 OSC 9，声音退化为响铃；终端不支持时自行忽略。
  const notifyBackend: NotifyBackend = {
    notify: (message) => { process.stdout.write(`\u001b]9;${message.title}: ${message.body}\u0007`); },
    playSound: () => { process.stdout.write("\u0007"); },
  };
  const notifier = createNotifyCenter({
    settings: notifySettings,
    focused: () => terminalFocused(),
    backend: notifyBackend,
  });
  // 短暂提示：控制器负责排队、悬停暂停与自动消失，视图只读快照。
  const toasts = createToastController();
  const [toastSnapshot, setToastSnapshot] = createSignal(toasts.snapshot());
  onCleanup(toasts.subscribe(() => setToastSnapshot(toasts.snapshot())));
  onCleanup(() => toasts.dispose());
  const [toastHovered, setToastHovered] = createSignal(false);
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

  const catalog = createMemo<readonly SlashCommand[]>(() => {
    const rows = [...availableSlashRows(slashCapabilities())];
    const seen = new Set(rows.map((command) => command.name));
    for (const command of expandSlashCommands(props.commandCatalog ?? [])) {
      if (seen.has(command.name)) continue;
      seen.add(command.name);
      rows.push(command);
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  });

  const paletteCommands = (): readonly Command[] => [
    ...catalog().map((command) => ({ id: command.name, title: `${command.name} — ${command.description ?? ""}` })),
    ...(props.commandList ?? []).filter((entry) => !catalog().some((command) => command.name === entry.id)),
  ];
  const modelLabel = () => effectiveModel();
  const homeNotices = () =>
    lines()
      .filter((message) => message.role === "notice")
      .map((message) => String(message.content));
  const handleSelectOption = (option: SelectOption) => {
    const openedKind = selectorOpen();
    if (openedKind === "stash" || openedKind === "queue") {
      drafts.handleDialogSelect(openedKind, option.value);
      setSelectorOpen(undefined);
      return;
    }
    if (openedKind === "sessions") {
      setSelectorOpen(undefined);
      navigation.tabBarProps().onActivate?.(option.value);
      return;
    }
    if (openedKind === "skills") {
      setSelectorOpen(undefined);
      // 选择器打开时编辑器已卸载：把技能提及写进待恢复草稿，由重挂载时应用。
      const snapshot = drafts.store.load(draftKey());
      const current = snapshot?.text ?? editorText();
      const next = (current.length === 0 || current.endsWith(" ") ? current : current + " ") + "@" + option.value + " ";
      setPendingRestore({ text: next, attachments: snapshot?.attachments ?? [] });
      return;
    }
    if (option.value === "__connect__") {
      setSelectorOpen("connect");
      return;
    }
    const kind = selectorOpen();
    setSelectorOpen(undefined);
    if (kind === "theme") {
      const next = option.value as TuiThemeName;
      setThemeName(next);
      theme.setActive(next);
    } else if (kind === "model") {
      setActiveModel(option.value);
      setPickedModel(option.value);
      props.onModelChange?.(option.value);
    }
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
    runLocalSlashCommand(input, {
      notify,
      openHelp: () => setHelpOpen(true),
      clearSession: () => {
        setLines([]);
        setResetKey((value) => value + 1);
      },
      newSession: () => {
        setLines([]);
        setResetKey((value) => value + 1);
        setSessionEpoch((value) => value + 1);
        if (props.onNewSession !== undefined) void props.onNewSession();
        notify("✓ New session started");
      },
      exit: () => props.onExit(),
      setTheme: (name) => {
        setThemeName(name);
        theme.setActive(name);
      },
      openThemeSelector: () => setSelectorOpen("theme"),
      openModelSelector: () => setSelectorOpen("model"),
      renameSession: (title) => {
        const trimmed = title.trim();
        if (trimmed.length === 0) { notify("重命名需要标题"); return; }
        if (!navigation.renameTab(trimmed)) notify("没有可重命名的会话");
        else notify(`已重命名：${trimmed}`);
      },
      setModel: (model) => {
        setActiveModel(model);
        setPickedModel(model);
        props.onModelChange?.(model);
      },
      knownModels: () => {
        const known = (props.modelList ?? []).map((option) => option.value);
        return known.length > 0 ? known : (props.models ?? []);
      },
      openSettings: () => setSelectorOpen("settings"),
      openConnect: () => setSelectorOpen("connect"),
      openStatus: () => setInfoView("status"),
      openDebug: () => setInfoView("debug"),
      openSessions: () => setSelectorOpen("sessions"),
      openSkills: () => {
        if ((props.resources?.skills ?? []).length === 0) return false;
        setSelectorOpen("skills");
        return true;
      },
      stashCurrent: () => drafts.stashCurrent(),
      popStash: () => drafts.popStash(),
      openStashList: () => drafts.openStashList(),
      openQueue: () => drafts.openQueue(),
      dropFirstQueued: () => drafts.dropFirstQueued(),
      runTranscript: (action, unavailable) => {
        if (dispatchTranscriptAction(action, transcriptActions())) return true;
        notify(unavailable);
        return true;
      },
      openTerminal: () => navigation.runPaletteCommand({ id: "panel.terminal", title: "打开终端" }),
    });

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
    if (accepted) setRoute("session");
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
    closeInfo: () => setInfoView(undefined),
    noteKey: (combo) => navigation.noteKey(combo),
    keymapConfig: props.keymapConfig,
  });
  onCleanup(() => runtimeKeymap.dispose());
  // 信息视图内容来自运行时真实状态：没有数据源的字段不列。
  const infoLines = (): readonly { readonly label: string; readonly value: string }[] => {
    const view = infoView();
    if (view === undefined) return [];
    const kernel = runtimeKeymap.kernel;
    const leader = kernel.config.leader;
    const base = [
      { label: "模型：", value: effectiveModel() ?? "未设置" },
      { label: "提供方：", value: props.provider ?? "未设置" },
      { label: "工作目录：", value: props.cwd ?? "未设置" },
      { label: "连接：", value: props.connection?.url ?? "未连接" },
      { label: "运行状态：", value: status() },
      { label: "路由：", value: route() },
      { label: "打开标签：", value: String(navigation.tabState().tabs.length) },
    ];
    if (view === "status") return base;
    return [
      ...base,
      { label: "终端尺寸：", value: `${dimensions().width}×${dimensions().height}` },
      { label: "事件源：", value: props.source === undefined ? "未接入" : "已接入" },
      { label: "键位层：", value: String(kernel.layers.layers().length) },
      { label: "已注册命令：", value: String(kernel.commands.all().length) },
      { label: "当前模式：", value: kernel.modes.current() },
      { label: "leader：", value: leader === null ? "禁用" : typeof leader === "string" ? leader : leader.name },
    ];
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
          <box flexDirection="column" flexGrow={1}>
            { }
            <BoundSlot name="tool" mode="replace">
              <text> </text>
            </BoundSlot>
            <BoundSlot name="message" mode="replace">
              <Show when={!isHome()} fallback={<HomeHero title={props.title} notices={homeNotices()} />}>
              <Show
                when={props.source}
                fallback={<ZetaFrame title={props.title} lines={lines().map(messageLine)} />}
              >
                {(sourceAccessor: () => EventSource) => (
                  <Transcript
                    source={sourceAccessor()}
                    cwd={props.cwd}
                    resources={props.resources}
                    onReady={(handle) => setTranscriptActions(handle)}
                    onFindStateChange={setFindOpen}
                    onOverlayStateChange={setTranscriptOverlayOpen}
                    onRestorePrompt={(text) => editorHandle()?.setValue(text)}
                    resetKey={resetKey()}
                    notices={lines()
                      .filter((message) => message.role === "notice" && message.homePhase !== true)
                      .map((message, index) => ({
                        kind: "notice" as const,
                        id: `n${index}-${String(message.content)}`,
                        tone: "muted" as const,
                        text: String(message.content),
                        atIndex: message.atEntryIndex,
                      }))}
                  />
                )}
              </Show>
              </Show>
            </BoundSlot>
          </box>
        }
        dock={
          <box width="100%" alignItems={isHome() ? "center" : "stretch"}>
            <box width="100%" maxWidth={isHome() ? 75 : undefined} flexDirection="column">
            <BoundSlot name="editor" mode="replace">
              <Show when={!approvalPending()} fallback={props.approvalUi !== undefined ? <ApprovalOverlay channel={props.approvalUi} /> : <text> </text>}>
              <Show when={selectorOpen() === undefined && !paletteOpen() && !overlayOpen() && !helpOpen() && infoView() === undefined}>
                    <ZetaEditor
                      commands={catalog()}
                      followUps={sharedFollowUps}
                      fileSearch={props.fileSearch}
                      mentionSources={{ skills: props.resources?.skills }}
                      cwd={props.cwd}
                      onNotify={notify}
                      onExit={props.onExit}
                      onInterrupt={() => props.onAbort?.()}
                      onOpenQueue={() => drafts.openQueue()}
                      status={status()}
                      placeholders={[
                        "输入消息，/ 查看命令",
                        "问问这个项目的技术栈",
                        "帮我修复一个小问题",
                      ]}
                      metaLabel={
                        [props.provider, modelLabel(), effort()]
                          .filter((part) => part !== undefined && part.length > 0)
                          .join(" · ") || undefined
                      }
                      suspended={dialogOpen() || findOpen()}
                      managedInput={runtimeKeymap.kernel.focus}
                      onChange={setEditorText}
                      onEscape={() => props.onAbort?.()}
                      onSubmitWithMode={(text, mode) => submit(text, mode)}
                      onSubmitParts={props.onSubmitParts}
                      onAttachmentDegraded={(count) => {
                        if (props.onAttachmentDegraded !== undefined) props.onAttachmentDegraded(count);
                        else if (!degradedNotified) {
                          degradedNotified = true;
                          notify("当前通道不支持直接识图，图片已转为引用");
                        }
                      }}
                      onShellCommand={props.onShellCommand}
                      onShellResult={(command, result) => {
                        setRoute("session");
                        if (props.onShellResult !== undefined) props.onShellResult(command, result);
                        else notify(`${result.ok ? "✓" : "✗"} ${command}${result.output.length > 0 ? `\n${result.output}` : ""}`); }}
                      onSubmitError={(error) => {
                        toasts.push(toastFromError(error));
                        props.onSubmitError?.(error);
                      }}
                      onHandle={(h) => {
                        setEditorHandle(h);
                        setEditorMountSeq((s) => s + 1);
                        props.onEditorHandle?.(h);
                        queueMicrotask(() => {
                          const pending = untrack(() => pendingRestore());
                          if (pending !== undefined) {
                            setPendingRestore(undefined);
                            h.setValue(pending.text);
                            h.restoreAttachments?.(pending.attachments);
                            return;
                          }
                          const snap = drafts.store.load(draftKey());
                          if (snap !== undefined && snap.text !== h.value()) {
                            h.setValue(snap.text);
                            h.restoreAttachments?.(snap.attachments);
                          }
                        });
                      }}
                    />
              </Show>
              </Show>
            </BoundSlot>
            <Show when={!isHome() && dimensions().width >= 80}>
              <FooterHints hints={navigation.footerHints()} width={dimensions().width} />
            </Show>
            <BoundSlot name="footer" mode="replace">
              <Show
                when={isHome()}
                fallback={
                  <FooterBridge
                    source={props.source}
                    model={effectiveModel() ?? "zeta"}
                    pwd={props.cwd}
                    provider={props.provider}
                    modelId={effectiveModel()}
                    telemetry={props.telemetry}
                  />
                }
              >
                <HomeFooterRow label={props.cwd ?? "本地会话"} version={props.title} />
              </Show>
            </BoundSlot>
            <BoundSlot name="hud" mode="replace">
              <text> </text>
            </BoundSlot>
            </box>
          </box>
        }
      />
        </box>
        <Sidebar {...navigation.sidebarProps()} />
        <RightPanel {...navigation.rightPanelProps()} />
      </box>
      </box>
      <BoundSlot name="overlay" mode="replace" />
      <BoundSlot name="overlay" mode="replace" />
        <RuntimeOverlays
          stack={dialogStack}
          navigation={navigation}
          overlays={overlayRouter}
          state={{ selector: selectorOpen(), confirm: overlayOpen(), help: helpOpen(), palette: paletteOpen(), model: effectiveModel(), effort: effort(), info: infoView() === undefined ? undefined : { title: infoView() === "status" ? "服务状态" : "调试信息", lines: infoLines() } }}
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
            runPalette: (command) => { setPaletteOpen(false); if (!navigation.runPaletteCommand(command)) void submit(`/${command.id}`); },
            cancelPalette: () => setPaletteOpen(false),
            closeInfo: () => setInfoView(undefined),
          }}
        />
      <ToastView
        snapshot={toastSnapshot()}
        terminalWidth={dimensions().width}
        hovered={toastHovered()}
        onHover={(entering) => { setToastHovered(entering); toasts.hover(entering); }}
        onClick={() => toasts.click()}
      />
    </>
  );
}
