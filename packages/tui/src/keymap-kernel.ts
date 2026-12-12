/**
 * 键位内核：组合模式栈、层注册表、序列控制、命令注册表与焦点托管。
 * 后续功能分支只依赖本模块导出的能力，不直接接触键位库。
 */
import type { HostPlatform, KeymapLike } from "./keymap-seam";
import { createModeStack, type Disposable, type ModeStack } from "./keymap-modes";
import {
  createFocusController,
  type FocusController,
  type FocusKind,
  type FocusScope,
} from "./keymap-focus";
import { createLayerRegistry, type LayerDefinition, type LayerRegistry } from "./keymap-layers";
import {
  createSequenceController,
  type PendingSequenceView,
  type SequenceController,
} from "./keymap-sequences";
import {
  createKeymapCommandRegistry,
  type CommandDescriptor,
  type KeymapCommandRegistry,
} from "./keymap-commands";
import { installKeymapAddons } from "./keymap-addons";
import { resolveKeymapConfig, type KeymapConfig, type ResolvedKeymapConfig } from "./keymap-config";

export interface KeymapKernelOptions {
  readonly keymap: KeymapLike;
  readonly config?: KeymapConfig;
  readonly platform?: HostPlatform;
  /** 命令定义在所有模式下可达；绑定仍由层门控。 */
  readonly globalCommands?: boolean;
}

export interface KeymapKernel {
  readonly modes: ModeStack;
  readonly focus: FocusController;
  readonly layers: LayerRegistry;
  readonly commands: KeymapCommandRegistry;
  readonly sequences: SequenceController;
  readonly config: ResolvedKeymapConfig;
  registerLayer(definition: LayerDefinition): Disposable;
  registerCommands(commands: readonly CommandDescriptor[]): Disposable;
  /** 把解析后的配置绑定注册为一个基础层；可重复调用以刷新。 */
  applyConfig(): void;
  pushMode(mode: string, active?: () => boolean): Disposable;
  pushScope(scope: FocusScope): Disposable;
  setFocus(kind: FocusKind): void;
  pushModal(scope?: FocusScope): Disposable;
  dispatch(id: string, input?: string): boolean | Promise<boolean>;
  shortcuts(id: string): readonly string[];
  pending(): PendingSequenceView | null;
  dispose(): void;
}

export function createKeymapKernel(options: KeymapKernelOptions): KeymapKernel {
  const { keymap } = options;
  const config = resolveKeymapConfig(options.config ?? {}, { platform: options.platform ?? "unknown" });
  const disposers: Array<() => void> = [];
  disposers.push(installKeymapAddons(keymap));
  const modes = createModeStack();
  const focus = createFocusController();
  const sequences = createSequenceController({
    keymap,
    leader: config.leader,
    leaderTimeoutMs: config.leaderTimeoutMs,
  });
  const layers = createLayerRegistry({
    keymap,
    modes,
    scopes: focus.scopes,
    leaderEnabled: () => sequences.leader !== null,
  });
  const commands = createKeymapCommandRegistry({ keymap, layers, global: options.globalCommands === true });
  let configLayer: Disposable | undefined;
  let disposed = false;

  return {
    modes,
    focus,
    layers,
    commands,
    sequences,
    config,
    registerLayer(definition) {
      const dispose = layers.registerLayer(definition);
      disposers.push(dispose);
      return dispose;
    },
    registerCommands(list) {
      const dispose = commands.registerCommands(list);
      disposers.push(dispose);
      return dispose;
    },
    applyConfig() {
      configLayer?.();
      const bindings = config.bindings.map((binding) => ({
        key: binding.key,
        cmd: binding.commandId,
        event: binding.event,
        preventDefault: binding.preventDefault,
        fallthrough: binding.fallthrough,
      }));
      configLayer = layers.registerLayer({
        id: "config:bindings",
        mode: "base",
        global: options.globalCommands === true,
        priority: 0,
        bindings,
      });
    },
    pushMode(mode, active) {
      return modes.push(mode, active);
    },
    pushScope(scope) {
      return focus.pushScope(scope);
    },
    setFocus(kind) {
      focus.setFocus(kind);
    },
    pushModal(scope) {
      return focus.pushModal(scope);
    },
    dispatch(id, input) {
      return commands.dispatch(id, input);
    },
    shortcuts(id) {
      return commands.shortcuts(id);
    },
    pending() {
      return sequences.pending();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      configLayer?.();
      configLayer = undefined;
      for (const dispose of disposers.reverse()) dispose();
      sequences.dispose();
    },
  };
}