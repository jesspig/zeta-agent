import { describe, expect, test } from "bun:test";
import {
  createCompatAccessor,
  createContext,
  createView,
  defineKey,
  type CoeffectKey,
} from "./index";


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
    expect(compat.registry.get(declared)).toBe("compat-visible");
    expect(compat[declared.symbol]).toBe("compat-visible");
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

});
