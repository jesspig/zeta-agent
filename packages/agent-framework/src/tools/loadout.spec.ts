import { describe, expect, test } from "bun:test";
import {
  TOOL_EXPOSURES,
  codemodeToolDeclaration,
  prepareLoadout,
  toolSearchDeclaration,
  type ExposedTool,
} from "./loadout";

/**
 * T-31 / AC-31：五态行为可测；默认 profile 不意外扩大暴露。
 */

const tool = <P,>(name: string, props: Partial<ExposedTool<P>> = {}): ExposedTool<P> => ({
  name,
  execute: () => name,
  ...props,
});

describe("T-31 工具暴露与 loadout", () => {
  test("五态枚举齐全且行为：direct/model-only 进模型，codemode/deferred/hidden 不进", () => {
    expect(TOOL_EXPOSURES).toEqual(["direct", "model-only", "codemode", "deferred", "hidden"]);
    const loadout = prepareLoadout([
      tool("direct"),
      tool("model-only", { exposure: "model-only" }),
      tool("codemode", { exposure: "codemode" }),
      tool("deferred", { exposure: "deferred" }),
      tool("hidden", { exposure: "hidden" }),
    ]);
    expect(loadout.modelVisible).toEqual(["direct", "model-only"]);
    // 存在但不给模型：entries 仍含全部五类。
    expect(loadout.entries).toHaveLength(5);
    expect(loadout.entries.find((e) => e.name === "hidden")?.exposure).toBe("hidden");
  });

  test("defaultActive=false 默认不进模型（不意外扩大暴露），显式覆盖才激活", () => {
    const tools = [tool("risky", { defaultActive: false })];
    expect(prepareLoadout(tools).modelVisible).toEqual([]);
    expect(prepareLoadout(tools, { activeOverrides: { risky: true } }).modelVisible).toEqual(["risky"]);
    expect(prepareLoadout(tools).entries[0]?.active).toBe(false);
  });

  test("延迟暴露：activate 返回新快照，不改原 loadout；hidden 永不可激活", () => {
    const base = prepareLoadout([
      tool("deferred", { exposure: "deferred" }),
      tool("hidden", { exposure: "hidden" }),
    ]);
    expect(base.modelVisible).toEqual([]);
    const activated = base.activate("deferred");
    // deferred 激活后仍不进模型（exposure 决定可见性，active 只是激活状态）
    expect(activated.modelVisible).toEqual([]);
    // model-only + deferred 的组合：激活后可进
    const combo = prepareLoadout([tool("x", { exposure: "deferred" })], {
      exposureOverrides: { x: "model-only" },
    });
    expect(combo.activate("x").modelVisible).toEqual(["x"]);
    // hidden 工具即便显式 activate 也不生效（安全边界）。
    const withHidden = prepareLoadout([tool("hidden", { exposure: "hidden" })]);
    expect(withHidden.activate("hidden").entries[0]?.active).toBe(false);
  });

  test("同名命名空间分组", () => {
    const loadout = prepareLoadout([
      tool("fs.read", { namespace: "fs" }),
      tool("fs.write", { namespace: "fs" }),
      tool("web.fetch", { namespace: "web" }),
    ]);
    expect(loadout.byNamespace()).toEqual({ fs: ["fs.read", "fs.write"], web: ["web.fetch"] });
  });

  test("hidden 不可被 exposureOverrides 覆盖扩大（安全边界）", () => {
    const loadout = prepareLoadout([tool("secret", { exposure: "hidden" })], {
      exposureOverrides: { secret: "direct" },
      activeOverrides: { secret: true },
    });
    expect(loadout.entries[0]?.exposure).toBe("hidden");
    expect(loadout.modelVisible).toEqual([]);
  });

  test("内置 codemode/tool-search 插件声明纳入五态与命名空间", () => {
    const cm = codemodeToolDeclaration();
    const ts = toolSearchDeclaration();
    expect(cm.exposure).toBe("codemode");
    expect(ts.exposure).toBe("deferred");
    expect(cm.namespace).toBe("builtin");
    const loadout = prepareLoadout([cm as ExposedTool, ts as ExposedTool]);
    expect(loadout.modelVisible).toEqual([]); // 默认 profile 不意外扩大暴露
    expect(loadout.entries).toHaveLength(2);
  });
});
