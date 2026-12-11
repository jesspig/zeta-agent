import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { ApprovalOverlay } from "./approval-ui";
import type { ApprovalUiChannel } from "./approval-ui";
import { ConnectDialog } from "./components/connect-dialog";
import { ModelPicker } from "./components/model-picker";
import { ConfirmOverlay } from "./components/overlay";
import { FooterBridge } from "./components/footer-bridge";
import { CommandPaletteView, type Command } from "./command-palette";
import { SelectDialog, SettingsSelector, ThemeSelector, type SelectOption } from "./components/selectors/selectors";
import { ZetaEditor, type SubmitMode } from "./components/editor";
import { Transcript } from "./components/transcript";
import { ViewportLayout } from "./components/layout-view";
import { createReactiveKeymap, isImeCompositionKey, resolveKittyCombo } from "./keymap";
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
  const [effort, setEffort] = createSignal<string | undefined>(props.reasoningEffort);
  const [resetKey, setResetKey] = createSignal(0);
  type SelectorKind = "model" | "theme" | "settings" | "connect";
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
  // 侧边栏：宽 42 列，窄于 82 列时自动隐藏，开关状态仅内存、切换不卸载编辑器故草稿保留。
  const dimensions = useTerminalDimensions();
  const [sidebarOpen, setSidebarOpen] = createSignal(true);
  const sidebarVisible = () => !isHome() && sidebarOpen() && dimensions().width >= 82;
  const [editorText, setEditorText] = createSignal("");
  let lastCtrlC = 0;

  if (props.source !== undefined) {
    const signals = createAgentSignals(props.source);
    onMount(() => {
      const off = signals.status.subscribe((value) => setStatus(value));
      const offTimeline = signals.timeline.subscribe((value) => {
        if (value.entries.length > 0) setRoute("session");
      });
      onCleanup(() => {
        off();
        offTimeline();
        signals.dispose();
      });
    });
  }

  const SELECTOR_TITLES: Readonly<Record<SelectorKind, string>> = {
    model: "选择模型",
    theme: "主题",
    settings: "设置",
    connect: "连接 API",
  };

  const modelOptions = (): readonly SelectOption[] => {
    const provided = props.modelList;
    if (provided !== undefined && provided.length > 0) {
      return provided.map((option) => ({
        value: option.value,
        label: option.label ?? option.value,
        ...(option.description !== undefined ? { description: option.description } : {}),
      }));
    }
    const ids = props.models ?? [];
    if (ids.length > 0) return ids.map((id) => ({ value: id, label: id }));
    // 未配置 API/Key 时不显示任何模型（无模型目录兜底）。
    return [];
  };

  const DEMO_OPTIONS = (): Readonly<Record<SelectorKind, readonly SelectOption[]>> => ({
    model: modelOptions(),
    connect: [],
    theme: [
      { value: "system", label: "system" },
      { value: "dark", label: "dark" },
      { value: "light", label: "light" },
    ],
    settings: [
      { value: "editor", label: "编辑器" },
      { value: "keymap", label: "快捷键" },
    ],
  });

  const catalog = createMemo<readonly SlashCommand[]>(() => {
    const builtin: SlashCommand[] = [
      { name: "help", description: "显示帮助与快捷键" },
      { name: "clear", description: "清空当前会话视图" },
      { name: "new", description: "新建会话" },
      { name: "model", description: "选择模型", argumentHint: "[model]" },
      { name: "theme", description: "切换主题", argumentHint: "[system|dark|light]" },
      { name: "settings", description: "打开设置" },
      { name: "connect", description: "设置 API 并拉取模型列表" },
      { name: "sidebar", description: "切换侧边栏" },
      { name: "compact", description: "压缩会话上下文" },
      { name: "export", description: "导出会话" },
      { name: "quit", description: "退出" },
    ];
    const seen = new Set(builtin.map((command) => command.name));
    const extra = (props.commandCatalog ?? []).filter((command) => !seen.has(command.name));
    return [...builtin, ...extra];
  });

  const paletteCommands = (): readonly Command[] => [
    ...catalog().map((command) => ({ id: command.name, title: `${command.name} — ${command.description ?? ""}` })),
    ...(props.commandList ?? []).filter((entry) => !catalog().some((command) => command.name === entry.id)),
  ];
  const modelLabel = () => props.currentModel ?? activeModel() ?? props.model;

  props.onPush((message) => {
    setLines((current) => [...current, message]);
    if (message.role !== "notice") setRoute("session");
  });

  const notify = (text: string): void => {
    setLines((current) => [...current, { role: "notice", content: text }]);
  };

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

  useKeyboard((key) => {
    if (key.eventType === "release" || isImeCompositionKey(key)) return;

    // 与目标终端 UI 一致：Ctrl+C 清空输入；空输入下 500ms 内二次按下退出。
    if (key.ctrl && key.name === "c") {
      if (editorText().trim().length === 0) {
        const now = Date.now();
        if (now - lastCtrlC < 500) {
          key.preventDefault();
          key.stopPropagation();
          props.onExit();
          return;
        }
        lastCtrlC = now;
      } else {
        lastCtrlC = 0;
      }
    }
    const action = keymap.resolve(resolveKittyCombo(key))?.action;
    if (action === "exit") {
      if (editorText().trim().length === 0) {
        key.preventDefault();
        key.stopPropagation();
        props.onExit();
      }
      return;
    }
    if (action === "confirm") {
      key.preventDefault();
      key.stopPropagation();
      setOverlayOpen((open) => !open);
      return;
    }
    if (action === "palette") {
      key.preventDefault();
      key.stopPropagation();
      setPaletteOpen((open) => !open);
      return;
    }
    if (action === "abort") {
      if (helpOpen()) {
        key.preventDefault();
        key.stopPropagation();
        setHelpOpen(false);
        return;
      }
      if (overlayOpen()) {
        key.preventDefault();
        key.stopPropagation();
        setOverlayOpen(false);
        return;
      }
      // 选择器/命令面板自行处理 Esc；编辑器负责关闭候选并触发 onAbort。
      return;
    }
    if (overlayOpen() && (key.name === "return" || key.name === "enter")) {
      key.preventDefault();
      key.stopPropagation();
      setOverlayOpen(false);
      props.onExit();
      return;
    }
    if (action === "model-selector") {
      key.preventDefault();
      key.stopPropagation();
      setSelectorOpen((kind) => (kind === "model" ? undefined : "model"));
      return;
    }
    // 连接对话框统一由 /connect 命令打开，不再占用 Ctrl+K。
  });

  return (
    <>
      {/* 七个官方槽位全部接线：插件 replace/extend 覆盖任一区域，基础内容作为 fallback。 */}
      <BoundSlot name="header" mode="replace">
        <text> </text>
      </BoundSlot>
      <box flexDirection="row" width="100%" flexGrow={1} minHeight={0}>
        <box flexGrow={1} minWidth={0} flexDirection="column">
      <ViewportLayout
        transcript={
          <box flexDirection="column" flexGrow={1}>
            {/* tool/message 为兄弟槽位：任一被 replace 不影响另一槽位渲染。 */}
            <BoundSlot name="tool" mode="replace">
              <text> </text>
            </BoundSlot>
            <BoundSlot name="message" mode="replace">
              <Show when={!isHome()} fallback={<HomeHero title={props.title} />}>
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
                      .filter((message) => message.role === "notice")
                      .map((message, index) => ({
                        kind: "notice" as const,
                        id: `n${index}-${String(message.content)}`,
                        tone: "muted" as const,
                        text: String(message.content),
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
              <Show
                when={selectorOpen() !== undefined}
                fallback={
                  <Show when={!paletteOpen() && !overlayOpen() && !helpOpen()}>
                    <ZetaEditor
                      commands={catalog()}
                      status={status()}
                      placeholders={[
                        "输入消息，/ 查看命令",
                        "问问这个项目的技术栈",
                        "帮我修复一个小问题",
                      ]}
                      metaLabel={
                        [
                          props.provider,
                          modelLabel(),
                          effort(),
                        ]
                          .filter((part) => part !== undefined && part.length > 0)
                          .join(" · ") || undefined
                      }
                      onChange={setEditorText}
                      onEscape={() => props.onAbort?.()}
                      onSubmitWithMode={(text, mode) => submit(text, mode)}
                      onSubmitError={props.onSubmitError}
                      onHandle={props.onEditorHandle}
                    />
                  </Show>
                }
              >
              {() => {
                const kind = selectorOpen() as SelectorKind;
                const options = DEMO_OPTIONS()[kind];
                const shared = {
                  options:
                    options.length > 0
                      ? options
                      : kind === "model"
                        ? [{ value: "__connect__", label: "未配置 API — 请用 /connect 连接" }]
                        : [{ value: "default", label: "默认" }],
                  onSelect: (option: SelectOption) => {
                    if (option.value === "__connect__") {
                      setSelectorOpen("connect");
                      return;
                    }
                    setSelectorOpen(undefined);
                    if (kind === "theme") {
                      const next = option.value as TuiThemeName;
                      setThemeName(next);
                      theme.setActive(next);
                    } else if (kind === "model") {
                      setActiveModel(option.value);
                      props.onModelChange?.(option.value);
                    }
                  },
                  onCancel: () => setSelectorOpen(undefined),
                };
                if (kind === "connect") {
                  return (
                    <ConnectDialog
                      initialUrl={props.connection?.url}
                      initialKey={props.connection?.key}
                      onSubmit={(url, key) => {
                        setSelectorOpen(undefined);
                        props.onConnect?.(url, key);
                      }}
                      onCancel={() => setSelectorOpen(undefined)}
                    />
                  );
                }
                if (kind === "model") {
                  const models = props.modelList ?? [];
                  if (models.length === 0) {
                    return (
                      <SelectDialog
                        title="选择模型"
                        options={[{ value: "__connect__", label: "未配置 API — 请用 /connect 连接" }]}
                        onSelect={() => setSelectorOpen("connect")}
                        onCancel={() => setSelectorOpen(undefined)}
                      />
                    );
                  }
                  return (
                    <ModelPicker
                      models={models}
                      current={props.currentModel ?? activeModel()}
                      effort={props.reasoningEffort ?? effort()}
                      onSelect={(value) => {
                        setActiveModel(value);
                        setSelectorOpen(undefined);
                        props.onModelChange?.(value);
                      }}
                      onEffort={(next) => {
                        setEffort(next);
                        props.onEffortChange?.(next);
                      }}
                      onCancel={() => setSelectorOpen(undefined)}
                    />
                  );
                }
                if (kind === "theme") return <ThemeSelector {...shared} title={SELECTOR_TITLES[kind]} />;
                return <SettingsSelector {...shared} title={SELECTOR_TITLES[kind]} />;
              }}
            </Show>
            </BoundSlot>
            <BoundSlot name="footer" mode="replace">
              <Show
                when={isHome()}
                fallback={
                  <FooterBridge
                    source={props.source}
                    model={props.currentModel ?? activeModel() ?? props.model ?? "zeta"}
                    pwd={props.cwd}
                    provider={props.provider}
                    modelId={props.currentModel ?? activeModel() ?? props.model}
                    telemetry={props.telemetry}
                  />
                }
              >
                <HomeFooterRow
                  label={
                    props.provider !== undefined && (props.currentModel ?? activeModel() ?? props.model) !== undefined
                      ? `${props.provider}/${props.currentModel ?? activeModel() ?? props.model}`
                      : (props.currentModel ?? activeModel() ?? props.model ?? "本地会话")
                  }
                  version={props.title}
                />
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
          <box
            width={42}
            flexShrink={0}
            flexDirection="column"
            backgroundColor={theme.color("bgRaised")}
            border={["left"]}
            borderColor={theme.color("borderMuted")}
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
          >
            <text fg={theme.color("accent")}>{props.title}</text>
            <box height={1} />
            <BoundSlot name="sidebar" mode="replace">
              <box flexDirection="column">
                <text fg={theme.color("muted")}>模型</text>
                <text>{modelLabel() ?? "未指定"}</text>
                <box height={1} />
                <text fg={theme.color("muted")}>提供方</text>
                <text>{props.provider ?? "本地"}</text>
                <box height={1} />
                <text fg={theme.color("muted")}>目录</text>
                <text>{props.cwd ?? "~"}</text>
                <box height={1} />
                <text fg={theme.color("muted")}>消息条数</text>
                <text>{String(lines().length)}</text>
              </box>
            </BoundSlot>
            <box flexGrow={1} />
            <BoundSlot name="sidebarFooter" mode="replace">
              <text fg={theme.color("muted")}>{`状态 ${status()}`}</text>
            </BoundSlot>
          </box>
        </Show>
      </box>
      <BoundSlot name="overlay" mode="replace">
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
        <Show when={props.approvalUi}>
          {(channel: () => ApprovalUiChannel) => <ApprovalOverlay channel={channel()} />}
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
