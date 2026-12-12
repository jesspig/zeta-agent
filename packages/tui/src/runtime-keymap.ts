/**
 * 运行时键位接线：在 `runtime-app` 中创建键位内核，注册应用命令与默认绑定，
 * 并驱动焦点作用域、模态暂停与待定序列提示。
 *
 * - 键位实例只经 `keymap-seam` 构造；
 * - 应用层、导航层、转录层与用户层按优先级分层注册，重复注册按裁决顺序解析；
 * - 对话框打开时压入模态作用域并暂停托管输入，关闭后恢复；
 * - 输入区的编辑手势仍由托管输入层处理，但只有内核判定可托管时才生效。
 */
import { createEffect, onCleanup } from "solid-js";
import type { CliRenderer } from "@opentui/core";
import { createEmptySeamKeymap } from "./keymap-seam";
import { createKeymapKernel, type KeymapKernel } from "./keymap-kernel";
import { formatKeyStroke } from "./keymap-keys";
import {
  DEFAULT_KEYMAP_CONFIG,
  mergeKeymapConfig,
  platformDefaultBindings,
  resolveKeymapConfig,
  type KeymapConfig,
} from "./keymap-config";
import type { CommandDescriptor } from "./keymap-commands";
import type { BindingDefinition, LayerDefinition } from "./keymap-layers";
import type { KeyBinding, TuiCommand } from "./keymap";
import type { NavigationController } from "./navigation-controller";
import type { EditorHandle } from "./components/editor-state";
import {
  TRANSCRIPT_SESSION_BINDINGS,
  dispatchTranscriptAction,
  type TranscriptActionsHandle,
} from "./transcript-commands";

interface RuntimeKeymapHost {
  readonly renderer: CliRenderer;
  readonly commands: readonly TuiCommand[];
  readonly keyBindings: () => readonly KeyBinding[];
  readonly navigation: NavigationController;
  readonly editorText: () => string;
  readonly editor: () => EditorHandle | undefined;
  readonly transcript: () => TranscriptActionsHandle | undefined;
  readonly onExit: () => void;
  readonly toggleOverlay: () => void;
  readonly togglePalette: () => void;
  readonly toggleModelSelector: () => void;
  readonly openThemeSelector: () => void;
  readonly closeHelp: () => void;
  readonly closeOverlay: () => void;
  readonly isHelpOpen: () => boolean;
  readonly isOverlayOpen: () => boolean;
  readonly isInfoOpen: () => boolean;
  readonly closeInfo: () => void;
  readonly isTerminalFocused: () => boolean;
  readonly isCompletionOpen: () => boolean;
  readonly noteKey: (combo: string) => void;
  /** 键位配置：leader、超时、覆盖、禁用与多键序列；启动期严格校验。 */
  readonly keymapConfig?: KeymapConfig;
}

interface RuntimeKeymap {
  readonly kernel: KeymapKernel;
  dispose(): void;
}

/** 旧式键位表里由根处理器直接执行、没有命令实现的动作。 */
function runtimeCommands(host: RuntimeKeymapHost): CommandDescriptor[] {
  let lastCtrlC = 0;
  return [
    {
      id: "app.confirm",
      title: "确认",
      run: () => { host.toggleOverlay(); return true; },
    },
    {
      id: "app.abort",
      title: "中止或关闭覆盖层",
      run: () => {
        if (host.isHelpOpen()) { host.closeHelp(); return true; }
        if (host.isOverlayOpen()) { host.closeOverlay(); return true; }
        if (host.isInfoOpen()) { host.closeInfo(); return true; }
        return false;
      },
    },
    {
      id: "app.confirm-exit",
      title: "确认并退出",
      run: () => { host.closeOverlay(); host.onExit(); return true; },
    },
    {
      id: "app.ctrl-c",
      title: "中断或清空",
      // 首次按下只是计时并放行给输入区；输入为空时 500ms 内再次按下才退出。
      run: () => {
        if (host.editorText().trim().length > 0) { lastCtrlC = 0; return false; }
        const now = Date.now();
        if (now - lastCtrlC < 500) { lastCtrlC = 0; host.onExit(); return true; }
        lastCtrlC = now;
        return false;
      },
    },
    {
      id: "palette.show",
      title: "命令面板",
      // 候选菜单打开时 ctrl+p/ctrl+n 属于候选导航。
      enabled: () => !host.isCompletionOpen(),
      run: () => { host.togglePalette(); return true; },
    },
    ...TRANSCRIPT_SESSION_BINDINGS.map((binding): CommandDescriptor => ({
      id: binding.action,
      title: binding.action,
      run: () => {
        dispatchTranscriptAction(binding.action, host.transcript());
        return true;
      },
    })),
  ];
}

/** 合并命令：同 id 后者覆盖前者，与旧式命令注册表的 Map 语义一致。 */
function mergeCommands(commands: readonly TuiCommand[], extras: readonly CommandDescriptor[]): CommandDescriptor[] {
  const merged = new Map<string, CommandDescriptor>();
  for (const command of commands) {
    merged.set(command.id, {
      id: command.id,
      title: command.title,
      group: command.group,
      enabled: command.enabled,
      run: () => { command.run(); return true; },
    });
  }
  for (const command of extras) merged.set(command.id, command);
  return [...merged.values()];
}

/** 注册键位内核、命令与分层绑定；返回的句柄负责全部逆注册。 */
export function createKeymapRuntime(host: RuntimeKeymapHost): RuntimeKeymap {
  const keymap = createEmptySeamKeymap(host.renderer);
  const platform = keymap.getHostMetadata().platform;
  const commands = mergeCommands(host.commands, runtimeCommands(host));
  const commandIds = new Set(commands.map((command) => command.id));
  // 默认配置叠加平台默认；本运行时未注册的命令不产生空绑定。
  const defaults = mergeKeymapConfig(DEFAULT_KEYMAP_CONFIG, { bindings: platformDefaultBindings(platform) });
  const knownDefaults = Object.fromEntries(
    Object.entries(defaults.bindings ?? {}).filter(([id]) => commandIds.has(id)),
  );
  const userConfig = host.keymapConfig ?? {};
  // 用户配置在启动期严格校验：未知键名、非法值与未知命令都失败关闭。
  resolveKeymapConfig(userConfig, { platform, knownCommands: commandIds });
  const kernel = createKeymapKernel({
    keymap,
    platform,
    globalCommands: true,
    config: mergeKeymapConfig({ ...defaults, bindings: knownDefaults }, userConfig),
  });
  const disposers: Array<() => void> = [];

  disposers.push(kernel.registerCommands(commands));

  // 默认与用户覆盖经同一配置层注册：改键、禁用与多键序列都由配置驱动。
  kernel.applyConfig();

  disposers.push(kernel.registerLayer({
    id: "runtime:navigation",
    mode: "base",
    priority: 0,
    bindings: host.navigation.feature.bindings.map((binding): BindingDefinition => ({
      key: binding.combo,
      cmd: binding.action,
    })),
  }));

  disposers.push(kernel.registerLayer({
    id: "runtime:transcript",
    mode: "base",
    priority: 1,
    bindings: TRANSCRIPT_SESSION_BINDINGS.map((binding): BindingDefinition => ({
      key: binding.combo,
      cmd: binding.action,
    })),
  }));

  let userLayer: (() => void) | undefined;
  let userSeq = 0;
  createEffect(() => {
    const bindings = host.keyBindings();
    userLayer?.();
    userLayer = undefined;
    if (bindings.length === 0) return;
    userSeq += 1;
    userLayer = kernel.registerLayer({
      id: `runtime:user:${userSeq}`,
      mode: "base",
      priority: 2,
      bindings: bindings.map((binding): BindingDefinition => ({
        key: binding.combo,
        cmd: binding.action,
      })),
    });
  });
  disposers.push(() => { userLayer?.(); userLayer = undefined; });

  // 模态对话框期间：基础层失效，对话框层只保留关闭优先级；
  // 列表类对话框在命令被拒后继续收到按键自行处理。
  disposers.push(kernel.registerLayer({
    id: "runtime:dialog",
    mode: "dialog",
    priority: 200,
    bindings: [{ key: "escape", cmd: "app.abort" }],
  }));

  // 确认框打开时，回车表示确认并退出（旧根处理器语义）。
  // 这两个层在任何模式下都生效，与引入命名模式前的行为一致。
  disposers.push(kernel.registerLayer({
    id: "runtime:confirm",
    global: true,
    priority: 100,
    enabled: () => host.isOverlayOpen(),
    bindings: [{ key: "return", cmd: "app.confirm-exit" }],
  }));

  // 终端聚焦时 ctrl+c 转发给终端程序，不走应用的退出确认。
  disposers.push(kernel.registerLayer({
    id: "runtime:ctrl-c",
    global: true,
    priority: 100,
    enabled: () => !host.isTerminalFocused(),
    bindings: [{ key: "ctrl+c", cmd: "app.ctrl-c" }],
  }));

  // 待定序列变化时同步 which-key 前缀提示。
  disposers.push(keymap.on("pendingSequence", (parts) => {
    const first = parts[0];
    host.noteKey(first === undefined ? "" : formatKeyStroke(first.stroke));
  }));

  disposers.push(kernel.pushScope({ id: "editor" }));

  return {
    kernel,
    dispose() {
      for (const dispose of disposers.reverse()) dispose();
      kernel.dispose();
    },
  };
}
