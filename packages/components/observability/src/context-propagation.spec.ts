import { describe, expect, test } from "bun:test";
import {
  createContextManager,
  filterSpansByDimension,
  resourceAttributes,
  withSpanDimensions,
} from "./context-propagation";
import type { OtlpSpan } from "./index";

/**
 * T-29 / AC-29：span 可按维度过滤；父子树正确（ALS 上下文挂父）。
 */

const span = (name: string, parentSpanId?: string): OtlpSpan => ({
  traceId: "a".repeat(32),
  spanId: name.repeat(16).slice(0, 16),
  ...(parentSpanId === undefined ? {} : { parentSpanId }),
  name,
  startTimeUnixNano: "1",
  endTimeUnixNano: "2",
});

describe("T-29 OTLP 资源与上下文传播", () => {
  test("resource 四属性齐全（+ service.name）", () => {
    const attrs = resourceAttributes({
      serviceName: "zeta-agent",
      environment: "production",
      client: "cli",
      runId: "run-1",
      instanceId: "inst-7",
    });
    const keys = attrs.map((attr) => attr.key);
    expect(keys).toContain("service.name");
    expect(keys).toContain("deployment.environment.name");
    expect(keys).toContain("opencode.client");
    expect(keys).toContain("opencode.run");
    expect(keys).toContain("service.instance.id");
    expect(attrs.find((a) => a.key === "deployment.environment.name")?.value.stringValue).toBe("production");
    // 可选属性未传时不伪造
    expect(resourceAttributes({ serviceName: "x" }).map((a) => a.key)).toEqual(["service.name"]);
  });

  test("ALS ContextManager：异步链路中挂父正确（父子 span id 一致）", async () => {
    const cm = await createContextManager();
    expect(cm.mode).toBe("als");
    const parent = { traceId: "t".repeat(32), spanId: "p".repeat(16) };
    const observed: (typeof parent | undefined)[] = [];
    await cm.run(parent, async () => {
      await Promise.resolve(); // 跨越微任务，ALS 上下文仍保持
      observed.push(cm.active());
    });
    expect(observed).toEqual([parent]);
    expect(cm.active()).toBeUndefined(); // 离开 run 上下文后清空
  });

  test("OTel SDK 动态 import 失败：降级 unavailable + diagnostic，不冒充 active", async () => {
    const cm = await createContextManager(async () => { throw new Error("MODULE_NOT_FOUND"); });
    expect(cm.mode).toBe("unavailable");
    expect(cm.diagnostic).toContain("MODULE_NOT_FOUND");
    // 降级不维护上下文，直接执行 fn（如实战测：返回值正常透传）
    const value = cm.run({ traceId: "x", spanId: "y" }, () => 42);
    expect(value).toBe(42);
    expect(cm.active()).toBeUndefined();
  });

  test("span 维度属性写入 plugin.id/fiber.uid/gen_ai.tool.name/tenant.realm", () => {
    const decorated = withSpanDimensions(span("root"), {
      pluginId: "plugin-a",
      fiberUid: "fiber-9",
      toolName: "bash",
      tenantRealm: "realm-1",
    });
    expect(decorated.attributes).toMatchObject({
      "plugin.id": "plugin-a",
      "fiber.uid": "fiber-9",
      "gen_ai.tool.name": "bash",
      "tenant.realm": "realm-1",
    });
    // 不写入空值
    expect(withSpanDimensions(span("x"), { pluginId: "" }).attributes).toEqual({});
  });

  test("按维度过滤 span：plugin/tenant/tool 三维度皆可用", () => {
    const spans = [
      withSpanDimensions(span("root"), { pluginId: "a", fiberUid: "f1", tenantRealm: "r1" }),
      withSpanDimensions(span("child", "p"), { pluginId: "b", fiberUid: "f2", tenantRealm: "r2", toolName: "bash" }),
    ];
    expect(filterSpansByDimension(spans, "pluginId", "a")).toHaveLength(1);
    expect(filterSpansByDimension(spans, "tenantRealm", "r2")[0]?.name).toBe("child");
    expect(filterSpansByDimension(spans, "toolName", "bash")).toHaveLength(1);
    expect(filterSpansByDimension(spans, "pluginId", "missing")).toHaveLength(0);
  });

  test("父子树正确：ALS 中嵌套 run 形成 parentSpanId 链", async () => {
    const cm = await createContextManager();
    const root = { traceId: "t".repeat(32), spanId: "r".repeat(16) };
    const chain: string[] = [];
    await cm.run(root, async () => {
      const parent = cm.active()!;
      const child = withSpanDimensions(span("child", parent.spanId), { pluginId: "p" });
      chain.push(`${parent.spanId}->${child.parentSpanId}`);
      await cm.run({ traceId: parent.traceId, spanId: "c".repeat(16) }, async () => {
        const nested = cm.active()!;
        chain.push(`${nested.spanId}`);
      });
    });
    expect(chain).toEqual([`${"r".repeat(16)}->${"r".repeat(16)}`, "c".repeat(16)]);
  });
});
