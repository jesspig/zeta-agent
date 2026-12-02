import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { DnsResolver, EgressTransport } from "./egress";

/** 生产 resolver：IP 字面量直通，主机名才经系统解析；解析结果交给数据面绑定。 */
export function createSystemDnsResolver(): DnsResolver {
  return async (host) => {
    if (isIP(host) !== 0) return host;
    const { lookup } = await import("node:dns/promises");
    const result = await lookup(host, { verbatim: true });
    return result.address;
  };
}

/**
 * 受控传输层：始终用已解析的 pinned.address 建连，原主机名只用于 Host/SNI。
 * 底层 fetch 不再获得主机名，因此没有二次解析与 DNS rebinding 窗口。
 */
export function createPinnedTransport(): EgressTransport {
  return async (url, init, pinned) => {
    const parsed = new URL(url);
    const headers: Record<string, string> = {};
    for (const [name, value] of new Headers(init?.headers)) headers[name] = value;
    if (headers.host === undefined) {
      headers.host = pinned.host + (parsed.port !== "" ? ":" + parsed.port : "");
    }
    const body = init?.body;
    if (
      body !== undefined && typeof body !== "string" && !(body instanceof Uint8Array) &&
      !(body instanceof ArrayBuffer)
    ) {
      throw new Error("EGRESS_PINNED_BODY_UNSUPPORTED");
    }
    const payload = body === undefined
      ? undefined
      : typeof body === "string"
        ? body
        : Buffer.from(body instanceof ArrayBuffer ? new Uint8Array(body) : body as Uint8Array);
    const reply = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const transport = parsed.protocol === "https:" ? https : http;
      const request = transport.request({
        hostname: pinned.address,
        port: parsed.port !== "" ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80,
        method: init?.method ?? "GET",
        path: parsed.pathname + parsed.search,
        headers,
        ...(parsed.protocol === "https:" ? { servername: pinned.host } : {}),
      }, resolve);
      request.on("error", reject);
      const signal = init?.signal;
      if (signal !== null && signal !== undefined) {
        if (signal.aborted) request.destroy(signal.reason);
        else signal.addEventListener("abort", () => request.destroy(signal.reason), { once: true });
      }
      request.end(payload);
    });
    const chunks: Buffer[] = [];
    for await (const chunk of reply) chunks.push(Buffer.from(chunk));
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(reply.headers)) {
      if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
      else if (value !== undefined) responseHeaders.set(name, value);
    }
    const code = reply.statusCode ?? 502;
    const empty = code === 204 || code === 304 || code < 200;
    return new Response(empty ? null : Buffer.concat(chunks), { status: code, headers: responseHeaders });
  };
}
