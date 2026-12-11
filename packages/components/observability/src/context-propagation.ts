import { AsyncLocalStorage } from "node:async_hooks";
import type { OtlpSpan } from "./index";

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
      return fn();
    },
  };
}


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

export function filterSpansByDimension(
  spans: readonly OtlpSpan[],
  dimension: keyof SpanDimensions,
  value: string
): readonly OtlpSpan[] {
  const key = ATTR_KEYS[dimension];
  return spans.filter((span) => span.attributes?.[key] === value);
}
