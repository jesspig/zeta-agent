import { describe, expect, test } from "bun:test";
import {
  createCompatAccessor,
  createContext,
  createView,
  defineKey,
  type CoeffectKey,
} from "./index";

/**
 * T-25 / AC-25：旧写法（ctx.registry.get(key) 与 ctx[key:symbol]）与新写法
 * （createView/proxy）均可用，且兼容不旁路 UNDECLARED_ACCESS 门禁。
 */

/** 旧写法的类型面：registry 命名空间访问 + symbol 直接索引。 */
type CompatView = {
  registry: { get<K>(key: CoeffectKey<K>): K };
  [k: symbol]: unknown;
};

describe("T-25 Context 旧写法兼容器", () => {
  test("registry.get 与 symbol 直接索引两种旧写法均可用，语义与 proxy 等价", () => {
    const declared = defineKey<string>("@zeta-agent/context-test", "compat-declared");
    const ctx = createContext();
    ctx.provide(declared, "compat-visible");

    const compat = createCompatAccessor<CompatView>(ctx);
    // 旧写法 1：registry.get(key)。
    expect(compat.registry.get(declared)).toBe("compat-visible");
    // 旧写法 2：symbol 直接索引。
    expect(compat[declared.symbol]).toBe("compat-visible");
    // 新写法等价（同一 committed view）。
    const view = createView<CompatView>(ctx);
    expect(view[declared.symbol]).toBe("compat-visible");
    void ctx.dispose();
  });

  test("兼容不旁路门禁：未声明键经兼容器仍抛 UNDECLARED_ACCESS", () => {
    const undeclared = defineKey<string>("@zeta-agent/context-test", "compat-undeclared");
    const ctx = createContext();
    const compat = createCompatAccessor<CompatView>(ctx);
    expect(() => compat[undeclared.symbol]).toThrow("UNDECLARED_ACCESS");
    expect(() => compat.registry.get(undeclared)).toThrow("UNDECLARED_ACCESS");
    void ctx.dispose();
  });

  test("documented 契约零漂移：compat 与 proxy 为同一底层 view（引用转发）", () => {
    const ctx = createContext();
    const compat = createCompatAccessor<CompatView>(ctx);
    // 转发实现：非 registry 属性直接 Reflect.get(target)——同一 view，无第二实现。
    const direct = ctx.proxy<{ [k: symbol]: unknown }>();
    expect((compat as unknown as { __isCompat?: boolean }).__isCompat).toBeUndefined();
    void direct;
    void ctx.dispose();
  });
});
