/**
 * 键位配置：默认值、用户覆盖、禁用、多绑定、平台默认与启动期校验。
 *
 * 配置错误在启动期失败关闭：未知键名或非法值都会抛出带键名的错误，
 * 不静默忽略。用户覆盖按命令 id 整体替换默认绑定。
 */
import type { HostPlatform, KeyLike, KeyStrokeInput } from "./keymap-seam";
import {
  DEFAULT_LEADER_KEY,
  DEFAULT_LEADER_TIMEOUT_MS,
  isKnownKeyName,
  normalizeKeyName,
  normalizeModifierName,
  normalizeSequenceString,
  splitBindingAlternatives,
} from "./keymap-keys";

export interface BindingObject {
  readonly key: string | KeyStrokeInput;
  readonly event?: "press" | "release";
  readonly preventDefault?: boolean;
  readonly fallthrough?: boolean;
}

export type BindingItem = string | KeyStrokeInput | BindingObject;
export type BindingValue = BindingItem | readonly (BindingItem | "none")[] | false | "none" | null | undefined;

export interface KeymapConfig {
  readonly leader?: KeyLike | false | "none" | null;
  readonly leaderTimeoutMs?: number;
  readonly bindings?: Readonly<Record<string, BindingValue>>;
}

export interface ResolvedBinding {
  readonly commandId: string;
  readonly key: string | KeyStrokeInput;
  readonly event: "press" | "release";
  readonly preventDefault?: boolean;
  readonly fallthrough?: boolean;
}

export interface ResolvedKeymapConfig {
  readonly leader: KeyLike | null;
  readonly leaderTimeoutMs: number;
  readonly bindings: readonly ResolvedBinding[];
  readonly disabled: readonly string[];
}

export interface ResolveKeymapConfigOptions {
  readonly platform?: HostPlatform;
  readonly knownCommands?: ReadonlySet<string>;
}

export class KeymapConfigError extends Error {
  readonly code = "INVALID_BINDING" as const;
  constructor(readonly key: string, detail: string) {
    super(`INVALID_BINDING: ${detail}（配置项：${key}）`);
    this.name = "KeymapConfigError";
  }
}

export const DEFAULT_KEYMAP_BINDINGS: Readonly<Record<string, BindingValue>> = Object.freeze({
  "app.exit": ["ctrl+d", "leader+q"],
  "app.abort": "escape",
  "app.confirm": "ctrl+g",
  "model.list": ["ctrl+l", "leader+m"],
  "session.new": "leader+n",
  "theme.switch": "leader+t",
  "help.show": ["leader+h", "f1"],
  "palette.show": "mod+p",
  "toggle.tools": "ctrl+o",
  "toggle.thinking": "ctrl+t",
  "copy.selection": "ctrl+shift+c",
});

export const DEFAULT_KEYMAP_CONFIG: KeymapConfig = Object.freeze({
  leader: DEFAULT_LEADER_KEY,
  leaderTimeoutMs: DEFAULT_LEADER_TIMEOUT_MS,
  bindings: DEFAULT_KEYMAP_BINDINGS,
});

/** 平台主修饰键：macOS 用 Command，其余用 Ctrl。 */
export function primaryModifier(platform: HostPlatform = "unknown"): "ctrl" | "super" {
  return platform === "macos" ? "super" : "ctrl";
}

/** 平台默认绑定：`mod` 展开为主修饰键。 */
export function platformDefaultBindings(platform: HostPlatform = "unknown"): Readonly<Record<string, BindingValue>> {
  const mod = primaryModifier(platform);
  return {
    "palette.show": `${mod}+p`,
    "copy.selection": platform === "macos" ? "super+c" : "ctrl+shift+c",
  };
}

/** 浅合并：bindings 按命令 id 覆盖，其余字段以后者为准。 */
export function mergeKeymapConfig(base: KeymapConfig, override: KeymapConfig): KeymapConfig {
  return {
    leader: override.leader !== undefined ? override.leader : base.leader,
    leaderTimeoutMs: override.leaderTimeoutMs !== undefined ? override.leaderTimeoutMs : base.leaderTimeoutMs,
    bindings: { ...(base.bindings ?? {}), ...(override.bindings ?? {}) },
  };
}

function expandPlatformToken(token: string, platform: HostPlatform): string {
  const parts = token.split("+");
  const expanded = parts.map((part) => {
    const modifier = normalizeModifierName(part);
    if (part.toLowerCase() === "mod") return primaryModifier(platform);
    return modifier ?? part;
  });
  return expanded.join("+");
}

function validateChordToken(token: string, configKey: string, platform: HostPlatform): void {
  const expanded = expandPlatformToken(token, platform);
  const parts = expanded.split("+");
  let keyName: string | undefined;
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.length === 0) throw new KeymapConfigError(configKey, "存在空键片段");
    if (normalizeModifierName(trimmed) !== undefined || trimmed.toLowerCase() === "mod") continue;
    if (keyName !== undefined) {
      throw new KeymapConfigError(configKey, `键 "${token}" 含多个非修饰键，请用空白分隔序列中的按键`);
    }
    keyName = trimmed;
  }
  if (keyName === undefined) throw new KeymapConfigError(configKey, `键 "${token}" 缺少按键名`);
  if (!isKnownKeyName(keyName)) {
    throw new KeymapConfigError(
      configKey,
      `未知键名 "${keyName}"；合法键名包括 a-z、0-9、标点与 return、escape、tab、space、backspace、delete、方向键、f1-f12 等`,
    );
  }
}

function validateSequenceString(value: string, configKey: string, platform: HostPlatform): void {
  for (const alternative of splitBindingAlternatives(value)) {
    const tokens = alternative.split(/\s+/).filter((token) => token.length > 0);
    for (const token of tokens) {
      if (token.toLowerCase() === "leader") continue;
      if (token.toLowerCase().startsWith("leader+")) {
        validateChordToken(token.slice("leader+".length), configKey, platform);
        continue;
      }
      validateChordToken(token, configKey, platform);
    }
  }
}

function resolveItem(
  commandId: string,
  item: BindingItem,
  platform: HostPlatform,
): ResolvedBinding[] {
  if (typeof item === "string") {
    validateSequenceString(item, commandId, platform);
    return splitBindingAlternatives(item).map((alternative) => {
      const tokens = alternative
        .split(/\s+/)
        .filter((token) => token.length > 0)
        .map((token) => (token.toLowerCase().startsWith("leader+") ? token : expandPlatformToken(token, platform)));
      return {
        commandId,
        key: normalizeSequenceString(tokens.join(" ")),
        event: "press" as const,
      };
    });
  }
  if ("name" in item) {
    const name = normalizeKeyName(item.name);
    if (!isKnownKeyName(name)) {
      throw new KeymapConfigError(commandId, `未知键名 "${item.name}"`);
    }
    return [{ commandId, key: { ...item, name }, event: "press" }];
  }
  validateSequenceString(typeof item.key === "string" ? item.key : item.key.name, commandId, platform);
  return [
    {
      commandId,
      key: typeof item.key === "string" ? normalizeSequenceString(item.key) : item.key,
      event: item.event ?? "press",
      preventDefault: item.preventDefault,
      fallthrough: item.fallthrough,
    },
  ];
}

/** 校验并展开配置；未知键名、非法值或未知命令都在这里失败。 */
export function resolveKeymapConfig(
  config: KeymapConfig,
  options: ResolveKeymapConfigOptions = {},
): ResolvedKeymapConfig {
  const platform = options.platform ?? "unknown";
  const leaderValue = config.leader === undefined ? DEFAULT_LEADER_KEY : config.leader;
  const leader: KeyLike | null =
    leaderValue === false || leaderValue === null || leaderValue === "none" ? null : leaderValue;
  if (leader !== null && typeof leader === "string") {
    validateChordToken(leader, "leader", platform);
  } else if (leader !== null && !isKnownKeyName(leader.name)) {
    throw new KeymapConfigError("leader", `未知键名 "${leader.name}"`);
  }
  const timeout = config.leaderTimeoutMs ?? DEFAULT_LEADER_TIMEOUT_MS;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new KeymapConfigError("leaderTimeoutMs", `leader 超时必须是正数，收到 ${String(timeout)}`);
  }
  const bindings: ResolvedBinding[] = [];
  const disabled: string[] = [];
  for (const [commandId, value] of Object.entries(config.bindings ?? {})) {
    if (options.knownCommands !== undefined && !options.knownCommands.has(commandId)) {
      throw new KeymapConfigError(commandId, `未知命令名 "${commandId}"`);
    }
    if (value === undefined || value === false || value === "none" || value === null) {
      disabled.push(commandId);
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === "none") continue;
        if (typeof item === "boolean" || item === null || item === undefined) {
          throw new KeymapConfigError(commandId, "数组绑定只能包含键字符串、键描述对象或绑定对象；false 请用于整体禁用");
        }
        bindings.push(...resolveItem(commandId, item, platform));
      }
      continue;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      throw new KeymapConfigError(commandId, `非法绑定值 ${String(value)}；合法值为键字符串、键描述对象、绑定对象、数组、false 或 none`);
    }
    bindings.push(...resolveItem(commandId, value as BindingItem, platform));
  }
  return { leader, leaderTimeoutMs: timeout, bindings, disabled };
}

/** 把现有 TUI 的三层键位表接入配置结构：action 作为命令 id，combo 作为绑定。 */
export function keymapConfigFromBindings(
  bindings: readonly { readonly combo: string; readonly action: string }[],
): KeymapConfig {
  const grouped: Record<string, string[]> = {};
  for (const binding of bindings) {
    (grouped[binding.action] ??= []).push(binding.combo);
  }
  return { bindings: grouped };
}
