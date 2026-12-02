import type { AgentStreamChunk, AgentStreamFn, AgentStreamRequest } from "../facade";
import {
  resolveAtBoundary,
  resolveOutboundFetch,
  withCredentialFetch,
  type CredentialBoundaryRef,
  type CredentialVault,
  type EgressPolicy,
  type EgressPolicyOptions,
  type OutboundClient,
  type Placeholder,
  type SecretBroker,
} from "@zeta-agent/security";
import { MODELS, PROVIDERS } from "./catalog.generated";
import { createModelRegistry } from "./registry";
import { createOpenAiStreamFn } from "./openai";
import { createOpenAiResponsesStreamFn } from "./openai-responses";
import { doneChunk, errorChunk, httpError, incompleteStreamChunk } from "./protocol";
import { withProviderRetry, type ProviderRetryOptions } from "./retry";
import { parseAnthropicSse, parseGoogleSse, toAnthropicContent, toAnthropicTools, toGoogleContents } from "./dispatch/protocol";

export interface ProviderConfig {
  /** provider id（如 openai / anthropic / groq）。 */
  readonly provider: string;
  /** 模型 id / 别名 / provider 侧模型名。 */
  readonly model: string;
  /** 显式 apiKey；缺省时按 PROVIDER_API_KEY_ENV / ZETA_API_KEY 读取环境变量。 */
  readonly apiKey?: string;
  /** 显式 baseUrl；缺省时用 catalog 的 defaultBaseUrl（可用 ZETA_BASE_URL 覆盖）。 */
  readonly baseUrl?: string;
  /**
   * 可选凭据注入：vault 与 broker 必须成对提供。
   * 成对提供时改用 issue() 占位符，真实 key 仅在 fetch 边界由 resolveAtBoundary 注入；
   * 不注入时保持原有从 env / 显式 apiKey 读取的行为不变。
   */
  readonly credentialVault?: CredentialVault;
  readonly secretBroker?: SecretBroker;
  /** 统一 credential boundary：优先级高于 vault 对，明文不进入 config。 */
  readonly credentialBoundary?: CredentialBoundaryRef;
  /** 统一出站客户端：provider 的默认 fetch 入口，策略与逐跳门禁由它集中承担。 */
  readonly outbound?: OutboundClient;
  /** 未提供 outbound 时用于包装注入 fetch 的显式策略；缺省空 allow，一律失败关闭。 */
  readonly egress?: EgressPolicy | EgressPolicyOptions;
  /** 显式启用时在输出前按中央策略重试；缺省保持既有单次请求行为。 */
  readonly retry?: ProviderRetryOptions | false;
}

interface ProviderInfo {
  readonly id: string;
  readonly defaultBaseUrl: string;
  readonly api: string;
}

const ENV_KEY_BY_PROVIDER: Readonly<Record<string, string>> = {
  openai: "OPENAI_API_KEY",
  "openai-responses": "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_API_KEY",
  bedrock: "BEDROCK_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
};

function resolveApiKey(provider: string, explicit?: string): string {
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const envName = ENV_KEY_BY_PROVIDER[provider] ?? "ZETA_API_KEY";
  const fromEnv = process.env[envName] ?? process.env.ZETA_API_KEY;
  if (fromEnv === undefined || fromEnv.length === 0) {
    throw new Error(`MISSING_API_KEY: 请设置 ${envName} 或 ZETA_API_KEY（凭据走环境变量，不入仓库）`);
  }
  return fromEnv;
}

function resolveBaseUrl(info: ProviderInfo, explicit?: string): string {
  const base = explicit ?? process.env.ZETA_BASE_URL ?? info.defaultBaseUrl;
  return base.replace(/\/+$/, "");
}

/**
 * 请求边界包装：provider 构造请求时只接触占位符 token，真实凭据在 fetch 调用前一刻
 * 由 resolveAtBoundary 校验绑定并注入。broker 返回的 `key` / `x-goog-api-key` 视为 URL
 * 查询参数注入（Google 风格），其余键作为 header 注入。
 */
function withCredentialBoundary(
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
    let nextInput: typeof input = input;
    for (const [name, value] of Object.entries(secrets)) {
      const lower = name.toLowerCase();
      if (lower === "key" || lower === "x-goog-api-key") {
        const parsed = new URL(url);
        parsed.searchParams.set("key", value);
        nextInput = parsed.toString();
      } else {
        headers.set(name, value);
      }
    }
    return fetchImpl(nextInput, { ...init, headers });
  }) as typeof fetch;
  // 不转发 preconnect：它会绕过 egress 门禁提前建连。
  return boundary;
}

export function createProviderStreamFn(
  config: ProviderConfig,
  fetchImpl: typeof fetch = fetch
): AgentStreamFn {
  const info = PROVIDERS.find((entry) => entry.id === config.provider) as ProviderInfo | undefined;
  if (info === undefined) {
    throw new Error(`UNKNOWN_PROVIDER: ${config.provider}（可用：${PROVIDERS.map((p) => p.id).join(", ")}）`);
  }
  // 只在所选 provider 的模型集合内解析别名，避免把别的 provider 的模型名发给当前端点。
  const registry = createModelRegistry(MODELS.filter((entry) => entry.provider === config.provider));
  const model = registry.resolve(config.model);
  if (model === undefined) throw new Error(`UNKNOWN_MODEL: ${config.model}`);
  const baseUrl = resolveBaseUrl(info, config.baseUrl);
  const modelName = model.name;

  // 边界优先级：credentialBroker > vault 对 > env / 显式 key。provider 侧永远只看到占位符 token。
  const vault = config.credentialVault;
  const broker = config.secretBroker;
  const unified = config.credentialBoundary;
  let apiKey: string;
  let boundaryFetch: typeof fetch = resolveOutboundFetch({
    ...(config.outbound === undefined ? {} : { outbound: config.outbound }),
    ...(config.egress === undefined ? {} : { egress: config.egress }),
    fetch: fetchImpl,
  });
  if (unified !== undefined) {
    apiKey = unified.handle.token;
    boundaryFetch = withCredentialFetch(unified.broker, unified.handle, boundaryFetch);
  } else if (vault !== undefined && broker !== undefined) {
    const parsedBase = new URL(baseUrl);
    const placeholder = vault.issue({
      name: `provider:${config.provider}:${modelName}`,
      binding: {
        scheme: parsedBase.protocol.replace(/:$/, ""),
        host: parsedBase.host,
        ...(parsedBase.pathname.replace(/\/+$/, "") !== ""
          ? { path: parsedBase.pathname.replace(/\/+$/, "") }
          : {}),
        methods: ["POST"],
      },
    });
    // provider 拿到的只是占位符 token；明文 key 不进入 config、请求 URL/header 构造对象或日志。
    apiKey = placeholder.token;
    boundaryFetch = withCredentialBoundary(vault, placeholder, broker, boundaryFetch);
  } else {
    apiKey = resolveApiKey(config.provider, config.apiKey);
  }

  let stream: AgentStreamFn;
  if (info.api === "openai-responses") {
    // OpenAI Responses API：/responses + instructions/input。
    stream = createOpenAiResponsesStreamFn({ baseUrl, apiKey, model: modelName }, boundaryFetch);
  } else if (info.api !== "anthropic-messages" && info.api !== "google-generate") {
    // openai-chat 与 bedrock-invoke 均通过 OpenAI 兼容 SSE 网关对接。
    stream = createOpenAiStreamFn({ baseUrl, apiKey, model: modelName }, boundaryFetch);
  } else {
    stream = async function* (request: AgentStreamRequest) {
      let url: string;
      let init: RequestInit;
      let parse: (body: ReadableStream<Uint8Array>, startedAt: number) => AsyncIterableIterator<AgentStreamChunk>;

    if (info.api === "anthropic-messages") {
      url = `${baseUrl}/messages`;
      const tools = toAnthropicTools(request.tools);
      init = {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: modelName,
          max_tokens: 4096,
          stream: true,
          system: request.messages.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n"),
          messages: request.messages
            .filter((m) => m.role !== "system")
            .map((m) => ({
              role: m.role === "assistant" ? "assistant" : "user",
              content: toAnthropicContent(m),
            })),
          ...(tools !== undefined ? { tools } : {}),
        }),
      };
      parse = parseAnthropicSse;
    } else {
      url = `${baseUrl}/models/${modelName}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
      const tools =
        request.tools === undefined || request.tools.length === 0
          ? undefined
          : [
              {
                functionDeclarations: request.tools.map((schema) => ({
                  name: schema.name,
                  description: schema.description,
                  parameters: {
                    type: "OBJECT",
                    properties: Object.fromEntries(
                      schema.parameters.map((parameter) => [
                        parameter.name,
                        { type: parameter.type.toUpperCase(), description: parameter.description },
                      ]),
                    ),
                    required: schema.parameters.filter((p) => p.required === true).map((p) => p.name),
                  },
                })),
              },
            ];
      init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: toGoogleContents(request.messages),
          ...(request.messages.some((m) => m.role === "system")
            ? {
                system_instruction: {
                  parts: [
                    {
                      text: request.messages
                        .filter((m) => m.role === "system")
                        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
                        .join("\n"),
                    },
                  ],
                },
              }
            : {}),
          ...(tools !== undefined ? { tools } : {}),
        }),
      };
      parse = parseGoogleSse;
    }

    const startedAt = Date.now();
    const response = await boundaryFetch(url, {
      ...init,
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });
    if (!response.ok) {
      yield errorChunk(httpError(config.provider, response));
      return;
    }
    if (response.body === null) {
      yield errorChunk({ code: "invalid_response", message: `${config.provider.toUpperCase()}_NO_BODY`, provider: config.provider });
      return;
    }
    yield* parse(response.body, startedAt);
    };
  }
  return config.retry === undefined || config.retry === false
    ? stream
    : withProviderRetry(stream, config.retry);
}
