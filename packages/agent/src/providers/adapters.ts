import type { AgentStreamFn } from "../facade";
import { createAnthropicStreamFn } from "./anthropic";
import { createGoogleStreamFn } from "./google";
import { createOpenAiResponsesStreamFn } from "./openai-responses";
import { createOpenAiStreamFn } from "./openai";

export interface ProviderAdapterConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly provider: string;
}

export type ProviderAdapter = (config: ProviderAdapterConfig, fetchImpl: typeof fetch) => AgentStreamFn;

/**
 * 按 catalog 的 api 字段注册的唯一协议表：新增协议只需写新适配器文件并在此登记一行，
 * 分发器不再按 api 分支构造请求。
 */
export const PROVIDER_ADAPTERS: Readonly<Record<string, ProviderAdapter>> = Object.freeze({
  "openai-chat": ({ baseUrl, apiKey, model }, fetchImpl) => createOpenAiStreamFn({ baseUrl, apiKey, model }, fetchImpl),
  "bedrock-invoke": ({ baseUrl, apiKey, model }, fetchImpl) => createOpenAiStreamFn({ baseUrl, apiKey, model }, fetchImpl),
  "openai-responses": ({ baseUrl, apiKey, model }, fetchImpl) => createOpenAiResponsesStreamFn({ baseUrl, apiKey, model }, fetchImpl),
  "anthropic-messages": createAnthropicStreamFn,
  "google-generate": createGoogleStreamFn,
});

export function resolveProviderAdapter(api: string): ProviderAdapter {
  const adapter = PROVIDER_ADAPTERS[api];
  if (adapter === undefined) throw new Error(`UNKNOWN_PROVIDER_API: ${api}`);
  return adapter;
}
