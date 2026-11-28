/**
 * 工具暴露与 loadout（T-31 / IF-21，plugin-system.md §7）。
 *
 * 五态 exposure：
 * - direct：模型与 UI 均可见（默认）；
 * - model-only：仅进 provider schema，UI 不展示；
 * - codemode：不直接暴露给模型，由 builtin:codemode 在代码模式中间接调用；
 * - deferred：存在但不给模型（按需激活后才进 schema）；
 * - hidden：完全不对外，内部使用。
 *
 * namespace 分组 + defaultActive 决定初始激活；prepareLoadout 在请求前按状态筛选
 * 工具（存在但不给模型 / 延迟暴露 / 同名命名空间分组）。
 *
 * 默认 profile 不意外扩大暴露：未声明 exposure 按 direct，但 defaultActive=false
 * 的工具默认不进 active 面（显式激活才进）。
 */
import type { AgentTool } from "../types";

export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";
export const TOOL_EXPOSURES: readonly ToolExposure[] = Object.freeze([
  "direct", "model-only", "codemode", "deferred", "hidden",
]);

/** 带暴露声明的工具（AgentTool 的扩展面；旧工具缺省即 direct+active）。 */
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
  /** provider schema 可见的工具名（direct/model-only 且 active）。 */
  readonly modelVisible: readonly string[];
  /** 全部登记工具（含 hidden/deferred，供 UI 与代码模式读取）。 */
  readonly entries: readonly LoadoutEntry[];
  /** 按命名空间分组（同 namespace 的工具归组，默认 "default"）。 */
  byNamespace(): Readonly<Record<string, readonly string[]>>;
  /** 显式激活延迟工具（返回新快照，不改当前 loadout）。 */
  activate(name: string): Loadout;
}

export interface LoadoutOptions {
  /** 覆盖工具的 defaultActive（如 profile 显式开启某工具）。 */
  readonly activeOverrides?: Readonly<Record<string, boolean>>;
  /** 覆盖 exposure（profile 可见性策略；不能扩大 hidden）。 */
  readonly exposureOverrides?: Readonly<Record<string, ToolExposure>>;
}

/**
 * prepareLoadout：在请求前按状态筛选工具。
 * 规则：hidden 永不进模型可见面（不可覆盖扩大）；codemode/deferred 默认不进模型；
 * direct/model-only 且 active 才进；defaultActive=false 需显式 activeOverrides 激活。
 */
export function prepareLoadout(tools: readonly ExposedTool[], options: LoadoutOptions = {}): Loadout {
  const entries = tools.map((tool): LoadoutEntry => {
    const requested = options.exposureOverrides?.[tool.name] ?? tool.exposure ?? "direct";
    // hidden 不可被覆盖扩大（security：内部工具不意外暴露）。
    const exposure: ToolExposure = (tool.exposure === "hidden") ? "hidden" : requested;
    // hidden 是内部工具：不参与激活状态（即便 defaultActive=true 也不 active）。
    const active = exposure === "hidden" ? false : (options.activeOverrides?.[tool.name] ?? tool.defaultActive ?? true);
    return {
      name: tool.name,
      tool,
      exposure,
      namespace: tool.namespace ?? "default",
      active,
    };
  });
  const modelVisible = entries
    .filter((entry) => entry.active && (entry.exposure === "direct" || entry.exposure === "model-only"))
    .map((entry) => entry.name);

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

/** 内置 codemode/tool-search 插件声明（builtin:*，纳入 profile 时用 factory 注入执行体）。 */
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
