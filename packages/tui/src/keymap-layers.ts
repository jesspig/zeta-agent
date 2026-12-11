/**
 * 层注册表：把业务层的命令、绑定、模式、优先级与启用条件映射到键位实例。
 *
 * 裁决顺序由键位实例保证：模式门 → 启用条件/焦点 → 序列匹配 → 优先级 →
 * 注册时间（新者优先）→ 同层声明顺序 → 命令自身启用条件。
 */
import type { KeyLike, KeyStrokeInput, SeamBinding, SeamCommand, KeymapLike } from "./keymap-seam";
import type { Disposable, ModeStack } from "./keymap-modes";
import type { FocusScopeStack } from "./keymap-focus";
import { normalizeSequenceString, splitBindingAlternatives } from "./keymap-keys";

export interface LayerCommand {
  readonly id: string;
  readonly enabled?: () => boolean;
  readonly run: (input?: string) => boolean | void | Promise<boolean | void>;
}

export interface BindingDefinition {
  readonly key: KeyLike | readonly KeyLike[];
  readonly cmd: string;
  readonly event?: "press" | "release";
  readonly preventDefault?: boolean;
  readonly fallthrough?: boolean;
}

export interface LayerDefinition {
  readonly id: string;
  readonly mode?: string;
  readonly global?: boolean;
  readonly priority?: number;
  readonly enabled?: () => boolean;
  readonly focus?: string;
  readonly commands?: readonly LayerCommand[];
  readonly bindings?: readonly BindingDefinition[];
}

export interface RegisteredLayer {
  readonly id: string;
  readonly mode: string;
  readonly global: boolean;
  readonly priority: number;
  readonly order: number;
  readonly commandIds: readonly string[];
  readonly bindingKeys: readonly string[];
  readonly definition: LayerDefinition;
}

export interface LayerRegistryOptions {
  readonly keymap: KeymapLike;
  readonly modes: ModeStack;
  readonly scopes?: FocusScopeStack;
  readonly leaderEnabled?: () => boolean;
}

export interface LayerRegistry {
  registerLayer(definition: LayerDefinition): Disposable;
  layers(): readonly RegisteredLayer[];
  has(id: string): boolean;
  get(id: string): RegisteredLayer | undefined;
}

export class KeymapLayerConflictError extends Error {
  readonly code = "KEYMAP_CONFLICT" as const;
  constructor(detail: string) {
    super(`KEYMAP_CONFLICT: ${detail}`);
    this.name = "KeymapLayerConflictError";
  }
}

function expandBindingKeys(
  key: KeyLike | readonly KeyLike[],
  leaderEnabled: () => boolean,
): KeyLike[] {
  const values = Array.isArray(key) ? key : [key];
  const result: KeyLike[] = [];
  for (const value of values) {
    if (typeof value !== "string") {
      result.push(value);
      continue;
    }
    for (const alternative of splitBindingAlternatives(value)) {
      const normalized = normalizeSequenceString(alternative);
      if (normalized.length === 0) continue;
      if (!leaderEnabled() && normalized.includes("<leader>")) continue;
      result.push(normalized);
    }
  }
  return result;
}

function displayKey(key: KeyLike): string {
  return typeof key === "string" ? key : key.name;
}

export function createLayerRegistry(options: LayerRegistryOptions): LayerRegistry {
  const { keymap, modes, scopes } = options;
  const leaderEnabled = options.leaderEnabled ?? (() => true);
  const layers = new Map<string, RegisteredLayer>();
  let order = 0;

  const modeAllows = (definition: LayerDefinition): boolean =>
    definition.global === true || (definition.mode ?? "base") === modes.current();

  const scopeAllows = (definition: LayerDefinition): boolean =>
    definition.focus === undefined || scopes === undefined || scopes.isReachable(definition.focus);

  return {
    registerLayer(definition) {
      if (layers.has(definition.id)) {
        throw new KeymapLayerConflictError(`层 "${definition.id}" 已注册`);
      }
      const seen = new Map<string, string>();
      const bindings: SeamBinding[] = [];
      const bindingKeys: string[] = [];
      for (const binding of definition.bindings ?? []) {
        const event = binding.event ?? "press";
        for (const key of expandBindingKeys(binding.key, leaderEnabled)) {
          const parts = keymap.parseKeySequence(key);
          const match = parts.map((part) => part.match).join("|");
          const conflictKey = `${event}:${match}`;
          const previous = seen.get(conflictKey);
          if (previous !== undefined) {
            throw new KeymapLayerConflictError(
              `层 "${definition.id}" 中键 "${displayKey(key)}" 与命令 "${previous}" 冲突`,
            );
          }
          seen.set(conflictKey, binding.cmd);
          bindingKeys.push(displayKey(key));
          bindings.push({
            key,
            cmd: binding.cmd,
            event: binding.event,
            preventDefault: binding.preventDefault,
            fallthrough: binding.fallthrough,
          });
        }
      }
      const commands: SeamCommand[] = (definition.commands ?? []).map((command) => ({
        name: command.id,
        enabled: command.enabled,
        run: (ctx) => command.run(ctx.input),
      }));
      const enabled = (): boolean =>
        (definition.enabled?.() ?? true) && modeAllows(definition) && scopeAllows(definition);
      const disposeLayer = keymap.registerLayer({
        priority: definition.priority ?? 0,
        enabled,
        commands,
        bindings,
      });
      const registered: RegisteredLayer = {
        id: definition.id,
        mode: definition.mode ?? "base",
        global: definition.global === true,
        priority: definition.priority ?? 0,
        order: order++,
        commandIds: commands.map((command) => command.name),
        bindingKeys,
        definition,
      };
      layers.set(definition.id, registered);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        disposeLayer();
        layers.delete(definition.id);
      };
    },
    layers() {
      return [...layers.values()].sort((a, b) => b.priority - a.priority || b.order - a.order);
    },
    has(id) {
      return layers.has(id);
    },
    get(id) {
      return layers.get(id);
    },
  };
}