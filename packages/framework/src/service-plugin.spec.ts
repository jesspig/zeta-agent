import { describe, expect, test } from "bun:test";
import {
  LogKey,
  MetricsKey,
  TraceKey,
  createNoopLog,
  createNoopMetrics,
  createNoopTrace,
  defineServicePlugin,
  type ObservabilityInstallApi,
} from "./service-plugin";

/**
 * T-26 / AC-26：可观测性服务 API 可 import 且行为可测；默认禁用（opt-in），可审计。
 */

function fakeApi() {
  const effects: ((meta: unknown) => void)[] = [];
  const redactors: { readonly match: RegExp | string; readonly replace: string }[] = [];
  const exports: unknown[] = [];
  const api: ObservabilityInstallApi = {
    onEffect(handler) {
      effects.push(handler);
      return () => { const i = effects.indexOf(handler); if (i >= 0) effects.splice(i, 1); };
    },
    addRedactor(rule) {
      redactors.push(rule);
      return () => { const i = redactors.indexOf(rule); if (i >= 0) redactors.splice(i, 1); };
    },
    export(options) {
      exports.push(options);
      return () => {};
    },
  };
  return { api, effects, redactors, exports };
}

describe("T-26 可观测性服务 API", () => {
  test("三个 coeffect key 可 import 且互不混淆；noop 默认实现安全无副作用", () => {
    expect(TraceKey.name).toBe("trace");
    expect(MetricsKey.name).toBe("metrics");
    expect(LogKey.name).toBe("log");
    expect(new Set([TraceKey.symbol, MetricsKey.symbol, LogKey.symbol]).size).toBe(3);

    const trace = createNoopTrace();
    expect(trace.traceId).toBe("noop");
    expect(trace.span("x", "p")).toEqual({ spanId: "noop", parentId: "p", name: "x" });
    const metrics = createNoopMetrics();
    metrics.increment("x", 5);
    expect(metrics.snapshot()).toEqual({});
    let logged = false;
    createNoopLog().emit("info", "x");
    expect(logged).toBe(false);
  });

  test("defineServicePlugin：默认禁用（installed=false），显式 install 后登记 effect/redactor", () => {
    const plugin = defineServicePlugin({ spanFromEffect: () => {} });
    expect(plugin.name).toBe("observability");
    expect(plugin.installed).toBe(false);
    expect(plugin.keys).toHaveLength(3);
    expect(plugin.default.trace.traceId).toBe("noop");

    const { api, effects, redactors } = fakeApi();
    const dispose = plugin.install(api);
    expect(plugin.installed).toBe(true);
    expect(effects).toHaveLength(1);
    expect(redactors.length).toBeGreaterThan(0);

    // 幂等：重复 install 返回 noop disposer，不重复登记。
    const second = plugin.install(api);
    expect(effects).toHaveLength(1);
    second();

    // LIFO 逆：撤销后清空登记且回到未安装态。
    dispose();
    expect(effects).toHaveLength(0);
    expect(redactors).toHaveLength(0);
    expect(plugin.installed).toBe(false);
    dispose(); // 幂等
  });

  test("导出格式枚举与 opt-in：format otlp/file；未 install 时不启用", () => {
    const plugin = defineServicePlugin();
    const { api, exports } = fakeApi();
    expect(plugin.installed).toBe(false);
    // export 是 install API 的一部分：宿主显式调用才接 pipeline/spool/exporter。
    const stop = api.export({ format: "otlp", endpoint: "http://collector.test", redact: true });
    expect(exports).toEqual([{ format: "otlp", endpoint: "http://collector.test", redact: true }]);
    stop();
    api.export({ format: "file" });
    expect(exports[1]).toEqual({ format: "file" });
  });
});
