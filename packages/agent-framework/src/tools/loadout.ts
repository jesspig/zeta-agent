import type { AgentTool } from "../types";

export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";
export const TOOL_EXPOSURES: readonly ToolExposure[] = Object.freeze([
  "direct", "model-only", "codemode", "deferred", "hidden",
]);

export interface ExposedTool<P = unknown> extends AgentTool<P> {
  readonly exposure?: ToolExposure;
  readonly namespace?: string;
  readonly defaultActive?: boolean;
}

export interface LoadoutEntry {
  readonly name: string;
  readonly tool: ExposedTool;
  readonly exposure: ToolExposure;
  readonly namespace: string;
  readonly active: boolean;
}

export interface Loadout {
  readonly modelVisible: readonly string[];
  readonly entries: readonly LoadoutEntry[];
  byNamespace(): Readonly<Record<string, readonly string[]>>;
  activate(name: string): Loadout;
}

export interface LoadoutOptions {
  readonly activeOverrides?: Readonly<Record<string, boolean>>;
  readonly exposureOverrides?: Readonly<Record<string, ToolExposure>>;
}

export function prepareLoadout(tools: readonly ExposedTool[], options: LoadoutOptions = {}): Loadout {
  const entries = tools.map((tool): LoadoutEntry => {
    const requested = options.exposureOverrides?.[tool.name] ?? tool.exposure ?? "direct";
    const exposure: ToolExposure = (tool.exposure === "hidden") ? "hidden" : requested;
    const active = exposure === "hidden" ? false : (options.activeOverrides?.[tool.name] ?? tool.defaultActive ?? true);
    return {
      name: tool.name,
      tool,
      exposure,
      namespace: tool.namespace ?? "default",
      active,
    };
  });

  const makeLoadout = (nextEntries: readonly LoadoutEntry[]): Loadout => {
    const visible = nextEntries
      .filter((entry) => entry.active && (entry.exposure === "direct" || entry.exposure === "model-only"))
      .map((entry) => entry.name);
    return {
      modelVisible: visible,
      entries: nextEntries,
      byNamespace() {
        const groups: Record<string, string[]> = {};
        for (const entry of nextEntries) {
          (groups[entry.namespace] ??= []).push(entry.name);
        }
        return Object.freeze(groups);
      },
      activate(name) {
        const updated = nextEntries.map((entry) =>
          entry.name === name && entry.exposure !== "hidden" ? { ...entry, active: true } : entry
        );
        return makeLoadout(updated);
      },
    };
  };
  return makeLoadout(entries);
}

export function codemodeToolDeclaration(): ExposedTool<{ code: string }> {
  return {
    name: "builtin:codemode",
    label: "Codemode",
    exposure: "codemode",
    namespace: "builtin",
    defaultActive: true,
    execute: () => ({ ok: true, note: "codemode 需宿主注入执行体" }),
  };
}

export function toolSearchDeclaration(): ExposedTool<{ query: string }> {
  return {
    name: "builtin:tool-search",
    label: "Tool Search",
    exposure: "deferred",
    namespace: "builtin",
    defaultActive: true,
    execute: () => ({ ok: true, note: "tool-search 需宿主注入检索体" }),
  };
}
