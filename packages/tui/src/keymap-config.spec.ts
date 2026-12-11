import { describe, expect, test } from "bun:test";
import {
  DEFAULT_KEYMAP_BINDINGS,
  DEFAULT_KEYMAP_CONFIG,
  KeymapConfigError,
  keymapConfigFromBindings,
  mergeKeymapConfig,
  platformDefaultBindings,
  primaryModifier,
  resolveKeymapConfig,
} from "./keymap-config";

describe("T-19 键位配置合并", () => {
  test("用户覆盖按命令 id 替换默认绑定，其余保持", () => {
    const merged = mergeKeymapConfig(DEFAULT_KEYMAP_CONFIG, {
      leader: "ctrl+a",
      leaderTimeoutMs: 1500,
      bindings: { "app.exit": "f4" },
    });
    expect(merged.leader).toBe("ctrl+a");
    expect(merged.leaderTimeoutMs).toBe(1500);
    expect(merged.bindings?.["app.exit"]).toBe("f4");
    expect(merged.bindings?.["session.new"]).toBe(DEFAULT_KEYMAP_BINDINGS["session.new"]);
    const resolved = resolveKeymapConfig(merged);
    expect(resolved.bindings.filter((binding) => binding.commandId === "app.exit")).toEqual([
      { commandId: "app.exit", key: "f4", event: "press" },
    ]);
  });

  test("false 与 none 禁用命令，空数组与空字符串不产生绑定", () => {
    const resolved = resolveKeymapConfig({
      bindings: {
        "a.one": false,
        "a.two": "none",
        "a.three": [],
        "a.four": "",
      },
    });
    expect(resolved.disabled).toEqual(["a.one", "a.two"]);
    expect(resolved.bindings).toEqual([]);
  });

  test("数组多绑定与逗号分隔都展开，数组中的 none 被丢弃", () => {
    const resolved = resolveKeymapConfig({
      bindings: {
        multi: ["ctrl+a,ctrl+b", "up", "none", { key: { name: "down", ctrl: true } }],
      },
    });
    expect(resolved.bindings.map((binding) => binding.key)).toEqual([
      "ctrl+a",
      "ctrl+b",
      "up",
      { name: "down", ctrl: true },
    ]);
  });

  test("绑定对象保留事件时刻、阻止默认与穿透选项", () => {
    const resolved = resolveKeymapConfig({
      bindings: {
        paste: { key: "ctrl+v", event: "release", preventDefault: false, fallthrough: true },
      },
    });
    expect(resolved.bindings).toEqual([
      { commandId: "paste", key: "ctrl+v", event: "release", preventDefault: false, fallthrough: true },
    ]);
  });

  test("leader 前缀绑定保留 leader 占位并归一", () => {
    const resolved = resolveKeymapConfig({ bindings: { quit: ["leader+q", "leader+Q"] } });
    // 单字符键保留大小写：大写字母等价于 shift 加小写字母，二者是不同序列。
    expect(resolved.bindings.map((binding) => binding.key)).toEqual(["<leader>q", "<leader>Q"]);
  });

  test("leader 可用 false/none 禁用，超时必须是正数", () => {
    expect(resolveKeymapConfig({ leader: false }).leader).toBeNull();
    expect(resolveKeymapConfig({ leader: "none" }).leader).toBeNull();
    expect(() => resolveKeymapConfig({ leaderTimeoutMs: 0 })).toThrow(KeymapConfigError);
    expect(() => resolveKeymapConfig({ leaderTimeoutMs: Number.NaN })).toThrow(/leaderTimeoutMs/);
  });

  test("平台默认：mod 展开为主修饰键", () => {
    expect(primaryModifier("macos")).toBe("super");
    expect(primaryModifier("linux")).toBe("ctrl");
    expect(platformDefaultBindings("macos")["palette.show"]).toBe("super+p");
    expect(platformDefaultBindings("windows")["palette.show"]).toBe("ctrl+p");
    const resolved = resolveKeymapConfig({ bindings: platformDefaultBindings("macos") }, { platform: "macos" });
    expect(resolved.bindings.map((binding) => binding.key)).toContain("super+p");
  });

  test("现有三层键位表可接入配置结构", () => {
    const config = keymapConfigFromBindings([
      { combo: "ctrl+p", action: "palette.show" },
      { combo: "ctrl+o", action: "toggle.tools" },
      { combo: "ctrl+t", action: "toggle.tools" },
    ]);
    expect(config.bindings).toEqual({
      "palette.show": ["ctrl+p"],
      "toggle.tools": ["ctrl+o", "ctrl+t"],
    });
  });
});

describe("T-19 配置校验与错误路径", () => {
  test("未知键名启动失败并指出键名", () => {
    expect(() => resolveKeymapConfig({ bindings: { probe: "ctrl+definitely-not-a-key" } })).toThrow(
      /definitely-not-a-key/,
    );
    expect(() => resolveKeymapConfig({ bindings: { probe: "ctrl+definitely-not-a-key" } })).toThrow(/INVALID_BINDING/);
  });

  test("非法值类型失败关闭", () => {
    expect(() => resolveKeymapConfig({ bindings: { probe: 42 as never } })).toThrow(/42/);
    expect(() => resolveKeymapConfig({ bindings: { probe: [false] as never } })).toThrow(/数组/);
    expect(() => resolveKeymapConfig({ bindings: { probe: true as never } })).toThrow(KeymapConfigError);
  });

  test("未知命令名在提供命令集合时失败", () => {
    const known = new Set(["known.command"]);
    expect(() =>
      resolveKeymapConfig({ bindings: { "missing.command": "ctrl+m" } }, { knownCommands: known }),
    ).toThrow(/missing.command/);
    expect(() =>
      resolveKeymapConfig({ bindings: { "known.command": "ctrl+m" } }, { knownCommands: known }),
    ).not.toThrow();
  });

  test("leader 本身也校验键名", () => {
    expect(() => resolveKeymapConfig({ leader: "ctrl+nope" })).toThrow(/nope/);
  });
});
