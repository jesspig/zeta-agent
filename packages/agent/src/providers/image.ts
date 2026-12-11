import {
  resolveOutboundFetch,
  withCredentialFetch,
  type CredentialBoundaryRef,
  type EgressPolicy,
  type EgressPolicyOptions,
  type OutboundClient,
} from "@zeta-agent/security";

export interface ImageSource {
  readonly data?: string;
  readonly url?: string;
  readonly mimeType: string;
}

export interface EncodedImage {
  readonly dataUrl: string;
  readonly mimeType: string;
}

export function encodeImage(source: ImageSource): EncodedImage {
  if (typeof source.data === "string" && source.data.length > 0) {
    return {
      dataUrl: `data:${source.mimeType};base64,${source.data}`,
      mimeType: source.mimeType,
    };
  }
  if (typeof source.url === "string" && source.url.length > 0) {
    return { dataUrl: source.url, mimeType: source.mimeType };
  }
  throw new Error("IMAGE_SOURCE_REQUIRED: 图片须提供 data(base64) 或 url");
}

export interface FetchImageOptions {
  readonly credentialBoundary?: CredentialBoundaryRef;
  readonly egress?: EgressPolicy | EgressPolicyOptions | { readonly policy: EgressPolicy };
  readonly outbound?: OutboundClient;
}

function normalizeEgress(
  egress: EgressPolicy | EgressPolicyOptions | { readonly policy: EgressPolicy } | undefined
): EgressPolicy | EgressPolicyOptions | undefined {
  if (egress === undefined) return undefined;
  return "policy" in egress ? egress.policy : egress;
}

export async function fetchImageBytes(
  source: ImageSource,
  options: FetchImageOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<Uint8Array> {
  if (typeof source.url !== "string" || source.url.length === 0) {
    throw new Error("IMAGE_SOURCE_REQUIRED: 远程抓取须提供 url");
  }
  const boundary = options.credentialBoundary;
  const outboundFetch = resolveOutboundFetch({
    ...(options.outbound === undefined ? {} : { outbound: options.outbound }),
    ...(() => {
      const egress = normalizeEgress(options.egress);
      return egress === undefined ? {} : { egress };
    })(),
    fetch: fetchImpl,
  });
  const gated = boundary === undefined
    ? outboundFetch
    : withCredentialFetch(boundary.broker, boundary.handle, outboundFetch);
  const response = await gated(source.url, { method: "GET" });
  if (!response.ok) throw new Error(`IMAGE_HTTP_${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export interface ImageContentPart {
  readonly type: "text" | "image_url";
  readonly text?: string;
  readonly image_url?: { readonly url: string };
}

export function imageMessage(
  text: string,
  source: ImageSource
): { readonly role: "user"; readonly content: readonly ImageContentPart[] } {
  const encoded = encodeImage(source);
  return {
    role: "user",
    content: [
      { type: "text", text },
      { type: "image_url", image_url: { url: encoded.dataUrl } },
    ],
  };
}
