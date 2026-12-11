import type { AgentStreamFn } from "../facade";
import {
  resolveOutboundFetch,
  type CredentialBoundaryRef,
  type CredentialVault,
  type EgressPolicy,
  type EgressPolicyOptions,
  type OutboundClient,
  type SecretBroker,
} from "@zeta-agent/security";
import { MODELS, PROVIDERS } from "./catalog.generated";
import { resolveProviderAdapter } from "./adapters";
import { resolveProviderCredential } from "./credential";
import { createModelRegistry } from "./registry";
import { withProviderRetry, type ProviderRetryOptions } from "./retry";

export interface ProviderConfig {
  readonly provider: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly credentialVault?: CredentialVault;
  readonly secretBroker?: SecretBroker;
  readonly credentialBoundary?: CredentialBoundaryRef;
  readonly outbound?: OutboundClient;
  readonly egress?: EgressPolicy | EgressPolicyOptions;
  readonly retry?: ProviderRetryOptions | false;
}

interface ProviderInfo {
  readonly id: string;
  readonly defaultBaseUrl: string;
  readonly api: string;
}

function resolveBaseUrl(info: ProviderInfo, explicit?: string): string {
  const base = explicit ?? process.env.ZETA_BASE_URL ?? info.defaultBaseUrl;
  return base.replace(/\/+$/, "");
}

export function createProviderStreamFn(
  config: ProviderConfig,
  fetchImpl: typeof fetch = fetch
): AgentStreamFn {
  const info = PROVIDERS.find((entry) => entry.id === config.provider) as ProviderInfo | undefined;
  if (info === undefined) {
    throw new Error(`UNKNOWN_PROVIDER: ${config.provider}（可用：${PROVIDERS.map((p) => p.id).join(", ")}）`);
  }
  const adapter = resolveProviderAdapter(info.api);
  const registry = createModelRegistry(MODELS.filter((entry) => entry.provider === config.provider));
  const model = registry.resolve(config.model);
  if (model === undefined) throw new Error(`UNKNOWN_MODEL: ${config.model}`);
  const baseUrl = resolveBaseUrl(info, config.baseUrl);
  const outboundFetch = resolveOutboundFetch({
    ...(config.outbound === undefined ? {} : { outbound: config.outbound }),
    ...(config.egress === undefined ? {} : { egress: config.egress }),
    credentialBound: true,
    fetch: fetchImpl,
  });
  const credential = resolveProviderCredential(config, baseUrl, model.name, outboundFetch);
  const stream = adapter(
    { baseUrl, apiKey: credential.apiKey, model: model.name, provider: config.provider },
    credential.fetch,
  );
  return config.retry === undefined || config.retry === false
    ? stream
    : withProviderRetry(stream, config.retry);
}
