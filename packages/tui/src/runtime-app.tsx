import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { ApprovalOverlay } from "./approval-ui";
import { ConfirmOverlay } from "./components/overlay";
import { FooterBridge } from "./components/footer-bridge";
import { CommandPaletteView, type Command } from "./command-palette";
import type { SelectOption } from "./components/selectors/selectors";
import { SelectorOverlay, SELECTOR_TITLES, type SelectorKind } from "./components/selector-overlay";
import { SessionSidebar, SidebarRows } from "./components/session-sidebar";
import { ZetaEditor, createFollowUpQueue, type EditorHandle, type SubmitMode } from "./components/editor";
import { createDraftController, type DraftSnapshot } from "./draft-store";
import { Transcript } from "./components/transcript";
import { ViewportLayout } from "./components/layout-view";
import { createReactiveKeymap } from "./keymap";
import { BUILTIN_SLASH_COMMANDS, createRootKeyHandler, createZetaCommands, type ZetaCommandDeps } from "./runtime-commands";
import { messageLine, HelpOverlay, HomeFooterRow, HomeHero, ZetaFrame } from "./runtime-ui";
import type { ZetaAppProps } from "./runtime-ui";
import type { RuntimeMessage, TuiThemeName } from "./runtime-types";
import { createAgentSignals } from "./signal";
import type { EventSource } from "./signal";
import type { SlashCommand } from "./slash";
import { createReactiveSlotHost } from "./slots-reactive";
import type { ZetaNativeSlots } from "./slots-native";
import { useTheme } from "./theme-context";

/** 根界面：视口（对话）+ 停靠区（编辑器/footer）+ 覆盖层。 */
export function ZetaApp(props: ZetaAppProps) {
  const theme = useTheme();
  const [lines, setLines] = createSignal<readonly RuntimeMessage[]>(props.messages);
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [overlayOpen, setOverlayOpen] = createSignal(false);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [, setThemeName] = createSignal<TuiThemeName>(props.theme ?? "dark");
  const [activeModel, setActiveModel] = createSignal<string | undefined>(props.model);
  // 单一事实源：用户在选择器中选过的模型优先于宿主滞后推送的 currentModel，
  // 否则界面显示的与实际请求模型可能不一致（宿主信号不会被选择动作回写）。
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
  const slotHost = createReactiveSlotHost<ZetaNativeSlots>(useRenderer());
  const BoundSlot = slotHost.BoundSlot;
  createEffect(() => {
    slotHost.apply(props.plugins ?? []);
  });
  onCleanup(() => slotHost.dispose());
  const [status, setStatus] = createSignal<"idle" | "streaming" | "tool">("idle");
  // 路由帧：无任何消息时首页，有消息或成功提交后切入会话页（IF-01）。
  const [route, setRoute] = createSignal<"home" | "session">(props.messages.length > 0 ? "session" : "home");
  const isHome = () => route() === "home";
  const draftKey = () => (isHome() ? "home" : `session-${sessionEpoch()}`);
  // 侧边栏：宽 42 列，窄于 82 列时自动隐藏，开关状态仅内存、切换不卸载编辑器故草稿保留。
  const dimensions = useTerminalDimensions();
  const [sidebarOpen, setSidebarOpen] = createSignal(true);
  const sidebarVisible = () => !isHome() && sidebarOpen() && dimensions().width >= 82;
  // 首页成组居中仅在纵向空间充足时启用，矮屏恢复全高布局避免英雄区被裁。
  const homeCentered = () => isHome() && dimensions().height >= 18;
  const [editorText, setEditorText] = createSignal("");
  const [timelineLength, setTimelineLength] = createSignal(0);

  if (props.source !== undefined) {
    const signals = createAgentSignals(props.source);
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

  const catalog = createMemo<readonly SlashCommand[]>(() => {
    const builtin = BUILTIN_SLASH_COMMANDS;
    const seen = new Set(builtin.map((command) => command.name));
    const extra = (props.commandCatalog ?? []).filter((command) => !seen.has(command.name));
    return [...builtin, ...extra];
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
  // 审批处理完毕后把保存的草稿还原到重挂载的编辑器（停靠区替换期间编辑器被卸载）：
  // 若编辑器已在效应运行前重挂载则直接写入当前 handle，否则登记标志等下一次挂载。
  createEffect(on(approvalPending, (now, prev) => {
    if (now && !prev) seqAtApproval = editorMountSeq();
    if (prev === true && !now) {
      const snap = drafts.store.load(draftKey());
      if (snap === undefined) return;
      const h = editorHandle();
      if (h !== undefined && editorMountSeq() > seqAtApproval) {
        h.setValue(snap.text);
        h.restoreAttachments?.(snap.attachments);
      }
      // 尚未重挂载时由 onHandle 的通用恢复在挂载微任务中落地同一快照。
    }
  }));

  const runLocalCommand = (input: string): boolean => {
    const trimmed = input.trim();
    const match = /^\/([A-Za-z0-9_-]+)(?::|\s+)?(.*)$/.exec(trimmed);
    if (match === null) return false;
    const name = match[1] ?? "";
    const rest = (match[2] ?? "").trim();
    switch (name) {
      case "help":
        setHelpOpen(true);
        return true;
      case "clear":
        setLines([]);
        setResetKey((value) => value + 1);
        return true;
      case "new":
        // 视图总是清空；宿主回调负责清空真正的会话上下文（agent.reset）。
        setLines([]);
        setResetKey((value) => value + 1);
        setSessionEpoch((value) => value + 1);
        if (props.onNewSession !== undefined) void props.onNewSession();
        notify("✓ New session started");
        return true;
      case "quit":
      case "exit":
        props.onExit();
        return true;
      case "theme":
        if (rest === "dark" || rest === "light" || rest === "system") {
          setThemeName(rest);
          theme.setActive(rest);
          notify(`theme: ${rest}`);
        } else {
          setSelectorOpen("theme");
        }
        return true;
      case "model": {
        // 优先从动态发现的 modelList 选择，兼容旧宿主只传 models 的情况。
        const known = (props.modelList ?? []).map((option) => option.value);
        const candidates = known.length > 0 ? known : (props.models ?? []);
        if (rest.length > 0 && candidates.includes(rest)) {
          setActiveModel(rest);
          setPickedModel(rest);
          props.onModelChange?.(rest);
          notify(`model: ${rest}`);
        } else {
          setSelectorOpen("model");
        }
        return true;
      }
      case "settings":
        setSelectorOpen("settings");
        return true;
      case "connect":
        setSelectorOpen("connect");
        return true;
      case "sidebar":
        setSidebarOpen((open) => !open);
        return true;
      case "stash": drafts.stashCurrent(); return true;
      case "stash-pop": drafts.popStash(); return true;
      case "stash-list": drafts.openStashList(); return true;
      case "queue": drafts.openQueue(); return true;
      case "queue-drop": drafts.dropFirstQueued(); return true;
      default:
        return false;
    }
  };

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

  // 键位响应式热更新：宿主调用 handle.setKeyBindings 后下一次按键即按新表解析。
  const keymap = createReactiveKeymap();
  createEffect(() => {
    keymap.setBindings(props.keyBindings ?? []);
  });

  // 命令注册表（IF-04）：领导键序列动作与既有应用动作统一经此分发。
  const commandDeps: ZetaCommandDeps = {
    onExit: () => props.onExit(),
    exitEnabled: () => editorText().trim().length === 0,
    toggleSidebar: () => setSidebarOpen((open) => !open),
    submitNewSession: () => { void submit("/new"); },
    openModelSelector: () => setSelectorOpen("model"),
    openThemeSelector: () => setSelectorOpen("theme"),
    openHelp: () => setHelpOpen(true),
  };
  const commands = createZetaCommands(commandDeps);

  useKeyboard(createRootKeyHandler({
    keymap, commands,
    editorText: () => editorText(),
    onExit: () => props.onExit(),
    toggleOverlay: () => setOverlayOpen((o) => !o),
    togglePalette: () => setPaletteOpen((o) => !o),
    toggleModelSelector: () => setSelectorOpen((k) => (k === "model" ? undefined : "model")),
    closeHelp: () => setHelpOpen(false),
    closeOverlay: () => setOverlayOpen(false),
    isHelpOpen: () => helpOpen(),
    isOverlayOpen: () => overlayOpen(),
  }));

  return (
    <>
      {/* 七个官方槽位全部接线：插件 replace/extend 覆盖任一区域，基础内容作为 fallback。 */}
      <BoundSlot name="header" mode="replace">
        <text> </text>
      </BoundSlot>
      <box flexDirection="column" width="100%" flexGrow={1} minHeight={0}>
      <box flexDirection="row" width="100%" flexGrow={homeCentered() ? undefined : 1} height={homeCentered() ? "62%" : undefined} minHeight={0}>
        <box flexGrow={1} minWidth={0} flexDirection="column">
      <ViewportLayout
        transcript={
          <box flexDirection="column" flexGrow={1}>
            {/* tool/message 为兄弟槽位：任一被 replace 不影响另一槽位渲染。 */}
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
              <Show when={selectorOpen() === undefined && !paletteOpen() && !overlayOpen() && !helpOpen()}>
                    <ZetaEditor
                      commands={catalog()}
                      followUps={sharedFollowUps}
                      fileSearch={props.fileSearch}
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
                      onSubmitError={props.onSubmitError}
                      onHandle={(h) => {
                        setEditorHandle(h);
                        setEditorMountSeq((s) => s + 1);
                        props.onEditorHandle?.(h);
                        // 挂载后微任务补写：此时 textarea 已就绪，待还原快照与审批后草稿在此落地。
                        queueMicrotask(() => {
                          const pending = untrack(() => pendingRestore());
                          if (pending !== undefined) {
                            setPendingRestore(undefined);
                            h.setValue(pending.text);
                            h.restoreAttachments?.(pending.attachments);
                            return;
                          }
                          // 通用恢复：编辑器重挂载后从草稿存储还原当前键快照，使对话框开关不丢草稿。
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
        <Show when={sidebarVisible()}>
          <SessionSidebar
            title={props.title}
            content={(
              <BoundSlot name="sidebar" mode="replace">
                <SidebarRows
                  modelLabel={modelLabel()}
                  provider={props.provider}
                  cwd={props.cwd}
                  messageCount={lines().length}
                />
              </BoundSlot>
            )}
            footer={(
              <BoundSlot name="sidebarFooter" mode="replace">
                <text fg={theme.color("muted")}>{`状态 ${status()}`}</text>
              </BoundSlot>
            )}
          />
        </Show>
      </box>
      </box>
      <BoundSlot name="overlay" mode="replace">
        <Show when={selectorOpen() !== undefined}>
          {() => {
            const kind = selectorOpen() as SelectorKind;
            return (
              <SelectorOverlay
                kind={kind}
                titles={SELECTOR_TITLES}
                modelIds={props.models}
                customOptions={
                  kind === "stash" ? drafts.stashOptions() : kind === "queue" ? drafts.queueOptions() : undefined
                }
                modelOptions={props.modelList ?? []}
                currentModel={effectiveModel()}
                effort={props.reasoningEffort ?? effort()}
                connection={props.connection}
                onSelectOption={handleSelectOption}
                onSelectModel={(value) => { setActiveModel(value); setPickedModel(value); setSelectorOpen(undefined); props.onModelChange?.(value); }}
                onEffort={(next) => { setEffort(next); props.onEffortChange?.(next); }}
                onConnectSubmit={(url, key) => { setSelectorOpen(undefined); props.onConnect?.(url, key); }}
                onOpenConnect={() => setSelectorOpen("connect")}
                onCancel={() => setSelectorOpen(undefined)}
              />
            );
          }}
        </Show>
        <Show when={overlayOpen()}>
          <ConfirmOverlay
            message="确定退出？"
            onConfirm={() => {
              setOverlayOpen(false);
              props.onExit();
            }}
            onCancel={() => setOverlayOpen(false)}
          />
        </Show>
        <Show when={helpOpen()}>
          <HelpOverlay onClose={() => setHelpOpen(false)} />
        </Show>
        <Show when={paletteOpen()}>
          <CommandPaletteView
            commands={paletteCommands()}
            onRun={(command: Command) => {
              setPaletteOpen(false);
              if (command.id === "sidebar") {
                setSidebarOpen((open) => !open);
                return;
              }
              submit(`/${command.id}`);
            }}
            onCancel={() => setPaletteOpen(false)}
          />
        </Show>
      </BoundSlot>
    </>
  );
}
