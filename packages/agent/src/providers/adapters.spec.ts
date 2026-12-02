import { describe, expect, test } from "bun:test";
import { createCredentialBroker, type CredentialBinding } from "@zeta-agent/security";
import { PROVIDER_ADAPTERS, resolveProviderAdapter } from "./adapters";
import { createProviderStreamFn } from "./dispatch";

function sse(frames: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode("data: " + frame + "\n\n"));
      controller.close();
    },
  });
}

function capture(): { calls: Array<{ url: string; headers: Headers }>; fetchImpl: typeof fetch } {
  const calls: Array<{ url: string; headers: Headers }> = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response(sse(["[DONE]"]), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("按 api 注册的唯一协议适配器表", () => {
  test("所有 catalog api 都有适配器，未知 api 失败关闭", () => {
    for (const api of ["openai-chat", "openai-responses", "anthropic-messages", "google-generate", "bedrock-invoke"]) {
      expect(typeof resolveProviderAdapter(api)).toBe("function");
    }
    expect(Object.keys(PROVIDER_ADAPTERS)).toHaveLength(5);
    expect(() => resolveProviderAdapter("unknown-api")).toThrow("UNKNOWN_PROVIDER_API");
  });

  test("Google 适配器只走 x-goog-api-key 头，URL 不含密钥", async () => {
    const { calls, fetchImpl } = capture();
    const stream = resolveProviderAdapter("google-generate")(
      { baseUrl: "https://google.test/v1beta", apiKey: "google-secret-value", model: "gemini", provider: "google" },
      fetchImpl,
    );
    for await (const _chunk of stream({ messages: [{ role: "user", content: "hi" }] })) void _chunk;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://google.test/v1beta/models/gemini:streamGenerateContent?alt=sse");
    expect(calls[0]!.url.includes("google-secret-value")).toBe(false);
    expect(calls[0]!.headers.get("x-goog-api-key")).toBe("google-secret-value");
  });

  test("Anthropic 适配器构造独立请求并由表分派", async () => {
    const { calls, fetchImpl } = capture();
    const stream = resolveProviderAdapter("anthropic-messages")(
      { baseUrl: "https://anthropic.test/v1", apiKey: "anthropic-secret", model: "sonnet", provider: "anthropic" },
      fetchImpl,
    );
    for await (const _chunk of stream({ messages: [{ role: "user", content: "hi" }] })) void _chunk;
    expect(calls[0]!.url).toBe("https://anthropic.test/v1/messages");
    expect(calls[0]!.headers.get("x-api-key")).toBe("anthropic-secret");
  });

  test("provider dispatch 用 broker 注入：URL 无密钥，真实 key 只在 header", async () => {
    const secret = "sk-provider-no-url-secret";
    const binding: CredentialBinding = { scheme: "https", host: "google.test", pathSegments: ["v1beta"], methods: ["POST"] };
    const broker = createCredentialBroker({ now: () => 0, headerName: "key" });
    const handle = broker.issue({ name: "google", binding, secret });
    const { calls, fetchImpl } = capture();
    const stream = createProviderStreamFn({
      provider: "google",
      model: "flash",
      baseUrl: "https://google.test/v1beta",
      credentialBoundary: { broker, handle },
      egress: { allow: [{ host: "google.test", port: 443 }] },
    }, fetchImpl);
    for await (const _chunk of stream({ messages: [{ role: "user", content: "hi" }] })) void _chunk;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.includes(secret)).toBe(false);
    expect(calls[0]!.url).not.toContain("key=");
    expect(calls[0]!.headers.get("x-goog-api-key")).toBe(secret);
    expect(JSON.stringify({ handle, provider: "google", baseUrl: "https://google.test/v1beta" }).includes(secret)).toBe(false);
  });
});
