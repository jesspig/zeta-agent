import { expect, test } from "bun:test";
import {
  createCommandRegistry,
  createKeymap,
  createReactiveKeymap,
  normalizeKeyCombo,
} from "./keymap";

test("领导键规范化：leader 前缀保留且第二键归一", () => {
  expect(normalizeKeyCombo("leader+B")).toBe("leader+b");
  expect(normalizeKeyCombo("leader+ctrl+B")).toBe("leader+ctrl+b");
  expect(normalizeKeyCombo("ctrl+x")).toBe("ctrl+x");
});

test("领导键序列：窗口内第二键命中默认动作", () => {
  const keymap = createReactiveKeymap();
  expect(keymap.feed("ctrl+x", 1000)).toEqual({ consumed: true });
  expect(keymap.feed("b", 1500)).toEqual({ consumed: true, action: "sidebar.toggle" });
  expect(keymap.resolve("leader+q")?.action).toBe("app.exit");
});

test("领导键序列：超时放弃等待并按普通键放行", () => {
  const keymap = createReactiveKeymap();
  keymap.feed("ctrl+x", 0);
  expect(keymap.feed("b", 5000)).toEqual({ consumed: false });
});

test("领导键序列：未登记第二键被吞掉且不残留等待", () => {
  const keymap = createReactiveKeymap();
  keymap.feed("ctrl+x", 0);
  expect(keymap.feed("z", 100)).toEqual({ consumed: true });
  expect(keymap.feed("b", 200)).toEqual({ consumed: false });
});

test("领导键序列：同层同序列重复注册显式冲突", () => {
  const keymap = createKeymap();
  keymap.register({ combo: "leader+b", action: "one", layer: "app" });
  expect(() => keymap.register({ combo: "leader+B", action: "two", layer: "app" })).toThrow("KEYMAP_CONFLICT");
});

test("命令注册表：按 id 分发并尊重启用谓词", () => {
  let enabled = false;
  let ran = 0;
  const registry = createCommandRegistry([
    { id: "probe.cmd", title: "探针", group: "测试", enabled: () => enabled, run: () => ran++ },
  ]);
  expect(registry.dispatch("probe.cmd")).toBe(false);
  expect(ran).toBe(0);
  enabled = true;
  expect(registry.dispatch("probe.cmd")).toBe(true);
  expect(ran).toBe(1);
  expect(registry.dispatch("missing.cmd")).toBe(false);
});
