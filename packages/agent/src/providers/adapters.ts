import type { AgentStreamFn } from "../facade";
import { createAnthropicStreamFn } from "./anthropic";
import { createGoogleStreamFn } from "./google";
import { createOpenAiResponsesStreamFn } from "./openai-responses";
import { createOpenAiStreamFn } from "./openai";

interface ProviderAdapterConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly provider: string;
}

type ProviderAdapter = (config: ProviderAdapterConfig, fetchImpl: typeof fetch) => AgentStreamFn;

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
