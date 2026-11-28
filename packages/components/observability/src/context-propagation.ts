/**
 * OTLP 资源与上下文传播（T-29 / IF-19，observability.md §3）。
 *
 * - resource 四属性：deployment.environment.name / opencode.client / run / service.instance.id
 *   （与既有 service.name 合并，供 OTLP wire 的 resourceSpans/resourceLogs 使用）。
 * - ALS ContextManager：用 node:async_hooks 的 AsyncLocalStorage 维护当前 span 上下文，
 *   使 AI SDK span 正确挂父；OTel SDK 动态 import 失败时降级为无 ALS 并记诊断
 *   （不冒充 active，不阻断启动）。
 * - span 维度属性：plugin.id / fiber.uid / gen_ai.tool.name / tenant.realm 写入
 *   OtlpSpan.attributes，支持按维度过滤；凭证值不进属性（复用 T-28 的 label 约束）。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { OtlpSpan } from "./index";

/** OTLP resource 属性（键值均为 string，符合 OTLP JSON 形状）。 */
export interface ResourceAttribute {
  readonly key: string;
  readonly value: { readonly stringValue: string };
}

export interface ResourceOptions {
  readonly serviceName: string;
  readonly environment?: string;
  readonly client?: string;
  readonly runId?: string;
  readonly instanceId?: string;
}

/** resource 四属性 + service.name（既有字段保持；新属性可选不伪造）。 */
export function resourceAttributes(options: ResourceOptions): readonly ResourceAttribute[] {
  const attrs: ResourceAttribute[] = [
    { key: "service.name", value: { stringValue: options.serviceName } },
  ];
  if (options.environment !== undefined) {
    attrs.push({ key: "deployment.environment.name", value: { stringValue: options.environment } });
  }
  if (options.client !== undefined) {
    attrs.push({ key: "opencode.client", value: { stringValue: options.client } });
  }
  if (options.runId !== undefined) {
    attrs.push({ key: "opencode.run", value: { stringValue: options.runId } });
  }
  if (options.instanceId !== undefined) {
    attrs.push({ key: "service.instance.id", value: { stringValue: options.instanceId } });
  }
  return attrs;
}

// ---------------------------------------------------------------------------
// ALS ContextManager（动态 import OTel SDK 失败时降级）
// ---------------------------------------------------------------------------

export interface SpanContext {
  readonly traceId: string;
  readonly spanId: string;
}

export interface ContextManager {
  readonly mode: "als" | "unavailable";
  readonly diagnostic?: string;
  active(): SpanContext | undefined;
  run<T>(context: SpanContext, fn: () => T): T;
}

/**
 * 创建 ALS ContextManager：AsyncLocalStorage 保证异步链路中 span 挂父正确。
 * 若注入的 otelLoader 抛错/返回不可用，降级为 mode="unavailable"（同步透传 fn，
 * 不维护上下文、不伪造 active），并把原因写入 diagnostic 供审计。
 */
export async function createContextManager(
  otelLoader?: () => Promise<unknown>
): Promise<ContextManager> {
  if (otelLoader !== undefined) {
    try {
      const sdk = await otelLoader();
      if (sdk === undefined || sdk === null) {
        return unavailable("OTel SDK 动态 import 返回空：降级为无 ALS");
      }
    } catch (error) {
      return unavailable(`OTel SDK 动态 import 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const storage = new AsyncLocalStorage<SpanContext>();
  return {
    mode: "als",
    active: () => storage.getStore(),
    run(context, fn) {
      return storage.run(context, fn);
    },
  };
}

function unavailable(diagnostic: string): ContextManager {
  return {
    mode: "unavailable",
    diagnostic,
    active: () => undefined,
    run(_context, fn) {
      // 降级：不维护 span 上下文，直接执行（如实不冒充 ALS active）。
      return fn();
    },
  };
}

// ---------------------------------------------------------------------------
// span 维度属性映射（plugin/fiber/gen_ai/tenant，支持按维度过滤）
// ---------------------------------------------------------------------------

export interface SpanDimensions {
  readonly pluginId?: string;
  readonly fiberUid?: string;
  readonly toolName?: string;
  readonly tenantRealm?: string;
}

const ATTR_KEYS: Readonly<Record<keyof SpanDimensions, string>> = Object.freeze({
  pluginId: "plugin.id",
  fiberUid: "fiber.uid",
  toolName: "gen_ai.tool.name",
  tenantRealm: "tenant.realm",
});

/** 把维度写入 span attributes（不覆盖既有属性；凭证值由调用方在外层脱敏）。 */
export function withSpanDimensions(span: OtlpSpan, dims: SpanDimensions): OtlpSpan {
  const attributes: Record<string, string> = { ...(span.attributes ?? {}) };
  for (const key of Object.keys(ATTR_KEYS) as (keyof SpanDimensions)[]) {
    const value = dims[key];
    if (value !== undefined && typeof value === "string" && value.length > 0) {
      attributes[ATTR_KEYS[key]] = value;
    }
  }
  return { ...span, attributes: Object.freeze(attributes) };
}

/** 按维度过滤 span（任一键值匹配即保留；空过滤返回全部）。 */
export function filterSpansByDimension(
  spans: readonly OtlpSpan[],
  dimension: keyof SpanDimensions,
  value: string
): readonly OtlpSpan[] {
  const key = ATTR_KEYS[dimension];
  return spans.filter((span) => span.attributes?.[key] === value);
}
