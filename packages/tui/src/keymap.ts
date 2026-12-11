export type KeyLayer = "tui" | "app" | "user";

export interface KeyComboInput {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
  readonly option?: boolean;
  readonly super?: boolean;
}

const MODIFIER_ORDER = ["ctrl", "shift", "meta", "option", "super"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

const MODIFIER_ALIASES: Readonly<Record<string, Modifier>> = {
  control: "ctrl",
  ctl: "ctrl",
  alt: "meta",
  opt: "option",
  option: "option",
  cmd: "super",
  command: "super",
};

const KEY_ALIASES: Readonly<Record<string, string>> = {
  enter: "return",
  esc: "escape",
  del: "delete",
  spacebar: "space",
  uparrow: "up",
  downarrow: "down",
  leftarrow: "left",
  rightarrow: "right",
};

function normalizeModifierMap(input: KeyComboInput | string): {
  name: string;
  modifiers: ReadonlySet<Modifier>;
} {
  if (typeof input === "string") {
    const parts = input.split("+").map((part) => part.trim()).filter((part) => part.length > 0);
    const modifiers = new Set<Modifier>();
    let name = "";
    for (const part of parts) {
      const lower = part.toLowerCase();
      const alias = MODIFIER_ALIASES[lower];
      if (alias !== undefined) modifiers.add(alias);
      else if (MODIFIER_ORDER.includes(lower as Modifier)) modifiers.add(lower as Modifier);
      else name = lower;
    }
    return { name: KEY_ALIASES[name] ?? name, modifiers };
  }

  const modifiers = new Set<Modifier>();
  for (const [key, value] of Object.entries(input)) {
    if (key === "name" || value !== true) continue;
    const lower = key.toLowerCase();
    if (MODIFIER_ORDER.includes(lower as Modifier)) modifiers.add(lower as Modifier);
    else if (MODIFIER_ALIASES[lower] !== undefined) modifiers.add(MODIFIER_ALIASES[lower] as Modifier);
  }
  const lower = input.name.toLowerCase();
  return { name: KEY_ALIASES[lower] ?? lower, modifiers };
}

export function normalizeKeyCombo(input: KeyComboInput | string): string {
  if (typeof input === "string") {
    const trimmed = input.trim().toLowerCase();
    if (trimmed.startsWith("leader+")) {
      const rest = normalizeKeyCombo(trimmed.slice("leader+".length));
      return `leader+${rest}`;
    }
  }
  const { name, modifiers } = normalizeModifierMap(input);
  const parts: string[] = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier));
  parts.push(name);
  return parts.join("+");
}

export function formatKeyCombo(key: KeyComboInput): string {
  return normalizeKeyCombo(key);
}

export function resolveKittyCombo(key: KeyComboInput): string {
  return normalizeKeyCombo(key);
}

export interface KeyWithComposition extends KeyComboInput {
  readonly isComposing?: boolean;
}

export function isImeCompositionKey(key: KeyWithComposition): boolean {
  return key.isComposing === true && key.name !== "process";
}

const LAYER_PRIORITY: Record<KeyLayer, number> = {
  tui: 0,
  app: 1,
  user: 2,
};

export interface KeyBinding {
  readonly combo: string;
  readonly action: string;
  readonly layer: KeyLayer;
}

export interface KeymapRegistry {
  register(binding: KeyBinding): () => void;
  resolve(combo: string): KeyBinding | undefined;
  list(): readonly KeyBinding[];
}

export class KeymapConflictError extends Error {
  readonly code = "KEYMAP_CONFLICT" as const;
  constructor(combo: string, layer: KeyLayer) {
    super(`KEYMAP_CONFLICT: ${combo} 已在 ${layer} 层注册`);
    this.name = "KeymapConflictError";
  }
}

export function createKeymap(): KeymapRegistry {
  const bindings: KeyBinding[] = [];

  return {
    register(binding) {
      const combo = normalizeKeyCombo(binding.combo);
      const duplicate = bindings.some(
        (existing) => existing.combo === combo && existing.layer === binding.layer,
      );
      if (duplicate) throw new KeymapConflictError(combo, binding.layer);
      const normalized: KeyBinding = { ...binding, combo };
      bindings.push(normalized);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const index = bindings.indexOf(normalized);
        if (index >= 0) bindings.splice(index, 1);
      };
    },
    resolve(combo) {
      const canonical = normalizeKeyCombo(combo);
      return bindings
        .filter((binding) => binding.combo === canonical)
        .sort((a, b) => LAYER_PRIORITY[b.layer] - LAYER_PRIORITY[a.layer])[0];
    },
    list() {
      return [...bindings];
    },
  };
}

export const TUI_DEFAULT_BINDINGS: readonly KeyBinding[] = Object.freeze([
  { combo: "ctrl+o", action: "toggle-tools", layer: "tui" },
  { combo: "ctrl+t", action: "toggle-thinking", layer: "tui" },
  { combo: "meta+return", action: "follow-up", layer: "tui" },
  { combo: "option+return", action: "follow-up", layer: "tui" },
  { combo: "ctrl+shift+c", action: "copy-selection", layer: "tui" },
]);

export const APP_DEFAULT_BINDINGS: readonly KeyBinding[] = Object.freeze([
  { combo: "escape", action: "abort", layer: "app" },
  { combo: "ctrl+d", action: "exit", layer: "app" },
  { combo: "ctrl+l", action: "model-selector", layer: "app" },
  { combo: "ctrl+g", action: "confirm", layer: "app" },
  { combo: "ctrl+p", action: "palette", layer: "app" },
]);

export interface RuntimeKeymapOptions {
  readonly bindings?: readonly KeyBinding[];
  readonly leaderCombo?: string;
  readonly leaderTimeoutMs?: number;
}

export const DEFAULT_LEADER_BINDINGS: readonly KeyBinding[] = Object.freeze([
  { combo: "leader+q", action: "app.exit", layer: "app" },
  { combo: "leader+n", action: "session.new", layer: "app" },
  { combo: "leader+m", action: "model.list", layer: "app" },
  { combo: "leader+t", action: "theme.switch", layer: "app" },
  { combo: "leader+h", action: "help.show", layer: "app" },
]);

export function createRuntimeKeymap(options: RuntimeKeymapOptions = {}): KeymapRegistry {
  const keymap = createKeymap();
  for (const binding of [
    ...TUI_DEFAULT_BINDINGS,
    ...APP_DEFAULT_BINDINGS,
    ...DEFAULT_LEADER_BINDINGS,
    ...(options.bindings ?? []),
  ]) {
    keymap.register(binding);
  }
  return keymap;
}

export interface LeaderFeedResult {
  readonly consumed: boolean;
  readonly action?: string;
}

export interface ReactiveKeymap extends KeymapRegistry {
  setBindings(bindings: readonly KeyBinding[]): void;
  feed(combo: string, now?: number): LeaderFeedResult;
}

export function createReactiveKeymap(options: RuntimeKeymapOptions = {}): ReactiveKeymap {
  let registry = createRuntimeKeymap(options);
  const leaderCombo = normalizeKeyCombo(options.leaderCombo ?? "ctrl+x");
  const leaderTimeoutMs = options.leaderTimeoutMs ?? 1000;
  let pendingSince: number | null = null;
  return {
    register(binding) {
      return registry.register(binding);
    },
    resolve(combo) {
      return registry.resolve(combo);
    },
    list() {
      return registry.list();
    },
    setBindings(bindings) {
      registry = createRuntimeKeymap({
        bindings,
        leaderCombo: options.leaderCombo,
        leaderTimeoutMs: options.leaderTimeoutMs,
      });
      pendingSince = null;
    },
    feed(comboInput, now = Date.now()) {
      const combo = normalizeKeyCombo(comboInput);
      if (pendingSince !== null) {
        const within = now - pendingSince <= leaderTimeoutMs;
        pendingSince = null;
        if (within) {
          const binding = registry.resolve(`leader+${combo}`);
          return binding !== undefined
            ? { consumed: true, action: binding.action }
            : { consumed: true };
        }
      }
      if (combo === leaderCombo) {
        pendingSince = now;
        return { consumed: true };
      }
      return { consumed: false };
    },
  };
}

export interface TuiCommand {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly enabled?: () => boolean;
  readonly run: () => void;
}

export interface CommandRegistry {
  list(): readonly TuiCommand[];
  get(id: string): TuiCommand | undefined;
  dispatch(id: string): boolean;
}

export function createCommandRegistry(commands: readonly TuiCommand[]): CommandRegistry {
  const byId = new Map(commands.map((command) => [command.id, command]));
  return {
    list: () => [...commands],
    get: (id) => byId.get(id),
    dispatch: (id) => {
      const command = byId.get(id);
      if (command === undefined) return false;
      if (command.enabled !== undefined && !command.enabled()) return false;
      command.run();
      return true;
    },
  };
}
