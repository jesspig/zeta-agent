import {
  resolveAtBoundary,
  withCredentialFetch,
  type CredentialBoundaryRef,
  type CredentialVault,
  type Placeholder,
  type SecretBroker,
} from "@zeta-agent/security";

export const ENV_KEY_BY_PROVIDER: Readonly<Record<string, string>> = Object.freeze({
  openai: "OPENAI_API_KEY",
  "openai-responses": "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_API_KEY",
  bedrock: "BEDROCK_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
});

export function resolveApiKey(provider: string, explicit?: string): string {
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const envName = ENV_KEY_BY_PROVIDER[provider] ?? "ZETA_API_KEY";
  const fromEnv = process.env[envName] ?? process.env.ZETA_API_KEY;
  if (fromEnv === undefined || fromEnv.length === 0) {
    throw new Error(`MISSING_API_KEY: 请设置 ${envName} 或 ZETA_API_KEY（凭据走环境变量，不入仓库）`);
  }
  return fromEnv;
}

/**
 * 请求边界包装：provider 只接触占位符 token，真实凭据在 fetch 前一刻注入。
 * 凭据只进 header：旧式查询名 key / x-goog-api-key 映射为 x-goog-api-key 头，
 * 绝不拼进 URL（URL 会进入日志、重定向来源与缓存）。
 */
export function withCredentialBoundary(
  vault: CredentialVault,
  placeholder: Placeholder,
  broker: SecretBroker,
  fetchImpl: typeof fetch
): typeof fetch {
  const boundary = ((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const secrets = resolveAtBoundary(vault, placeholder, { url, method }, broker);
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(secrets)) {
      const lower = name.toLowerCase();
      headers.set(lower === "key" ? "x-goog-api-key" : name, value);
    }
    return fetchImpl(input, { ...init, headers });
  }) as typeof fetch;
  // 不转发 preconnect：它会绕过 egress 门禁提前建连。
  return boundary;
}

export interface ProviderCredentialConfig {
  readonly provider: string;
  readonly apiKey?: string;
  readonly credentialVault?: CredentialVault;
  readonly secretBroker?: SecretBroker;
  readonly credentialBoundary?: CredentialBoundaryRef;
}

export interface ResolvedCredential {
  /** provider 可见的 key；broker 模式下只是占位符。 */
  readonly apiKey: string;
  /** 唯一允许 provider 使用的 fetch；真实凭据只在此边界注入。 */
  readonly fetch: typeof fetch;
}

/** 边界优先级：credentialBroker > vault 对 > env / 显式 key。 */
export function resolveProviderCredential(
  config: ProviderCredentialConfig,
  baseUrl: string,
  modelName: string,
  outboundFetch: typeof fetch
): ResolvedCredential {
  const unified = config.credentialBoundary;
  if (unified !== undefined) {
    return { apiKey: unified.handle.token, fetch: withCredentialFetch(unified.broker, unified.handle, outboundFetch) };
  }
  const vault = config.credentialVault;
  const broker = config.secretBroker;
  if (vault !== undefined && broker !== undefined) {
    const parsedBase = new URL(baseUrl);
    const placeholder = vault.issue({
      name: `provider:${config.provider}:${modelName}`,
      binding: {
        scheme: parsedBase.protocol.replace(/:$/, "") as "http" | "https",
        host: parsedBase.host,
        ...(parsedBase.pathname.replace(/\/+$/, "") !== ""
          ? { path: parsedBase.pathname.replace(/\/+$/, "") }
          : {}),
        methods: ["POST"],
      },
    });
    return {
      apiKey: placeholder.token,
      fetch: withCredentialBoundary(vault, placeholder, broker, outboundFetch),
    };
  }
  return { apiKey: resolveApiKey(config.provider, config.apiKey), fetch: outboundFetch };
}
