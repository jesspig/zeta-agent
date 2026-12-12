/**
 * 命令注册表：命令元数据的唯一入口，服务命令面板、斜杠命令与 footer 提示。
 *
 * - 按 id 注册与逆注册；重复 id 显式报错；
 * - 可达性只返回当前模式/层可达且启用的命令；
 * - dispatch 分发可达命令，未知命令返回 false 并记录；
 * - shortcuts 从同一份绑定来源格式化快捷键。
 */
import type { KeymapLike } from "./keymap-seam";
import type { Disposable } from "./keymap-modes";
import type { LayerCommand, LayerRegistry } from "./keymap-layers";
import { formatKeyParts } from "./keymap-keys";

export interface SlashCommandSpec {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly arguments?: string;
}

export interface CommandDescriptor {
  readonly id: string;
  readonly title: string;
  readonly group?: string;
  /** 是否允许出现在命令面板，默认 true。 */
  readonly panel?: boolean;
  readonly slash?: SlashCommandSpec;
  readonly enabled?: () => boolean;
  readonly run: (input?: string) => boolean | void | Promise<boolean | void>;
}

export interface CommandView {
  readonly descriptor: CommandDescriptor;
  readonly reachable: boolean;
  readonly shortcuts: readonly string[];
}

export interface KeymapCommandRegistryOptions {
  readonly keymap: KeymapLike;
  readonly layers: LayerRegistry;
  readonly layerIdPrefix?: string;
  readonly mode?: string;
  readonly priority?: number;
  /** 命令定义在任何模式下可达；绑定仍由层门控。 */
  readonly global?: boolean;
}

export interface KeymapCommandRegistry {
  registerCommands(commands: readonly CommandDescriptor[]): Disposable;
  resolve(id: string): CommandDescriptor | undefined;
  has(id: string): boolean;
  all(): readonly CommandDescriptor[];
  reachable(): readonly CommandDescriptor[];
  entries(): readonly CommandView[];
  dispatch(id: string, input?: string): boolean | Promise<boolean>;
  shortcuts(id: string): readonly string[];
  /** 分发过的未知命令 id，用于诊断日志。 */
  unknown(): readonly string[];
}

export class CommandConflictError extends Error {
  readonly code = "KEYMAP_CONFLICT" as const;
  constructor(id: string) {
    super(`KEYMAP_CONFLICT: 命令 id "${id}" 已注册`);
    this.name = "CommandConflictError";
  }
}

export function createKeymapCommandRegistry(options: KeymapCommandRegistryOptions): KeymapCommandRegistry {
  const { keymap, layers } = options;
  const commands = new Map<string, CommandDescriptor>();
  const unknownIds: string[] = [];
  let sequence = 0;

  const reachableNames = (): Set<string> =>
    new Set(keymap.getCommands({ visibility: "reachable" }).map((command) => command.name));

  return {
    registerCommands(list) {
      const batch = new Set<string>();
      for (const command of list) {
        if (commands.has(command.id) || batch.has(command.id)) throw new CommandConflictError(command.id);
        batch.add(command.id);
      }
      for (const command of list) commands.set(command.id, command);
      const layerId = `${options.layerIdPrefix ?? "commands:registry"}:${sequence++}`;
      const layerCommands: LayerCommand[] = list.map((command) => ({
        id: command.id,
        enabled: command.enabled,
        run: (input) => command.run(input),
      }));
      const disposeLayer = layers.registerLayer({
        id: layerId,
        mode: options.mode ?? "base",
        global: options.global === true,
        priority: options.priority ?? -1000,
        commands: layerCommands,
      });
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        disposeLayer();
        for (const command of list) {
          if (commands.get(command.id) === command) commands.delete(command.id);
        }
      };
    },
    resolve(id) {
      return commands.get(id);
    },
    has(id) {
      return commands.has(id);
    },
    all() {
      return [...commands.values()];
    },
    reachable() {
      const names = reachableNames();
      return [...commands.values()].filter((command) => names.has(command.id));
    },
    entries() {
      const names = reachableNames();
      return [...commands.values()].map((descriptor) => ({
        descriptor,
        reachable: names.has(descriptor.id),
        shortcuts: this.shortcuts(descriptor.id),
      }));
    },
    dispatch(id, input) {
      const command = commands.get(id);
      if (command === undefined) {
        unknownIds.push(id);
        return false;
      }
      if (command.enabled !== undefined && !command.enabled()) return false;
      if (!reachableNames().has(id)) return false;
      const result = command.run(input);
      if (result instanceof Promise) return result.then((value) => value !== false);
      return result !== false;
    },
    shortcuts(id) {
      const bindings = keymap.getCommandBindings({ commands: [id], visibility: "registered" }).get(id) ?? [];
      const formatted: string[] = [];
      for (const binding of bindings) {
        const text = formatKeyParts(binding.sequence);
        if (text.length > 0 && !formatted.includes(text)) formatted.push(text);
      }
      return formatted;
    },
    unknown() {
      return [...unknownIds];
    },
  };
}