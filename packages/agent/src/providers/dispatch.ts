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
  /** provider id（如 openai / anthropic / groq）。 */
  readonly provider: string;
  /** 模型 id / 别名 / provider 侧模型名。 */
  readonly model: string;
  /** 显式 apiKey；缺省时按 PROVIDER_API_KEY_ENV / ZETA_API_KEY 读取环境变量。 */
  readonly apiKey?: string;
  /** 显式 baseUrl；缺省时用 catalog 的 defaultBaseUrl（可用 ZETA_BASE_URL 覆盖）。 */
  readonly baseUrl?: string;
  /** 可选凭据注入：vault 与 broker 必须成对提供；明文只在 fetch 边界出现。 */
  readonly credentialVault?: CredentialVault;
  readonly secretBroker?: SecretBroker;
  /** 统一 credential boundary：优先级高于 vault 对。 */
  readonly credentialBoundary?: CredentialBoundaryRef;
  /** 统一出站客户端：provider 的唯一 fetch 入口。 */
  readonly outbound?: OutboundClient;
  /** 未提供 outbound 时用于包装注入 fetch 的显式策略；缺省空 allow，失败关闭。 */
  readonly egress?: EgressPolicy | EgressPolicyOptions;
  /** 显式启用时按中央策略重试；缺省单次请求。 */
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

/**
 * 分发器只有一个职责：解析 provider/model → 唯一出站入口 → 凭据边界 → 按 api 查表交付。
 * 协议请求构造与 SSE 解析全部在适配器中，新增协议无需修改这里。
 */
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
    // provider 请求始终携带凭据；即使边界在网关之后注入，也按凭据安全传输裁决。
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
