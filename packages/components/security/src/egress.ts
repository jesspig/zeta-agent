import { isIP } from "node:net";

export interface EgressRule {
  readonly host: string;
  readonly port?: number;
}

export interface EgressTarget {
  readonly host: string;
  readonly port: number;
}

export interface EgressPolicy {
  readonly defaultAction: "deny";
  readonly allow: readonly EgressRule[];
  readonly denyAlways: readonly EgressRule[];
}

export interface EgressPolicyOptions {
  readonly allow?: readonly EgressRule[];
  readonly denyAlways?: readonly EgressRule[];
}

export function createEgressPolicy(options: EgressPolicyOptions = {}): EgressPolicy {
  return {
    defaultAction: "deny",
    allow: options.allow ?? [],
    denyAlways: options.denyAlways ?? [],
  };
}

function matches(rule: EgressRule, target: EgressTarget): boolean {
  return rule.host === target.host && (rule.port === undefined || rule.port === target.port);
}

export function isEgressAllowed(policy: EgressPolicy, target: EgressTarget): boolean {
  return decideEgress(policy, target).allowed;
}

export function assertEgressAllowed(policy: EgressPolicy, target: EgressTarget): void {
  const decision = decideEgress(policy, target);
  if (!decision.allowed) throw new Error(decision.reason ?? "EGRESS_DENIED");
}

export function resolveEgressTarget(url: string): EgressTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("INVALID_EGRESS_URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("INVALID_EGRESS_URL");
  const port = parsed.port !== ""
    ? Number(parsed.port)
    : parsed.protocol === "https:"
      ? 443
      : parsed.protocol === "http:"
        ? 80
        : Number.NaN;
  if (!Number.isInteger(port) || port <= 0) throw new Error("INVALID_EGRESS_URL");
  return { host: parsed.hostname, port };
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h);
}

function isPrivateAddress(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "0.0.0.0" || h === "::") return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
  const m = /^172\.(\d+)\./.exec(h);
  if (m !== null && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (/^169\.254\./.test(h) || /^100\.64\./.test(h) || /^fc/i.test(h) || /^fe[89ab]/i.test(h)) return true;
  return false;
}

export function isForbiddenAddress(address: string): boolean {
  const value = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped !== null && mapped[1] !== undefined) return isPrivateAddress(mapped[1]);
  if (isPrivateAddress(value)) return true;
  if (isIP(value) !== 4) return false;
  const octets = value.split(".").map(Number);
  const first = octets[0];
  const second = octets[1];
  return first === 0 || first === 192 && second === 0 ||
    first === 198 && (second === 18 || second === 19) || (first ?? -1) >= 224;
}

export interface EgressDecision {
  readonly allowed: boolean;
  readonly reason?: "EGRESS_DENIED" | "EGRESS_PRIVATE_ADDRESS" | "EGRESS_INSECURE_SCHEME";
}

export interface EgressDecisionContext {
  readonly resolvedAddress?: string;
  readonly scheme?: string;
  readonly carriesCredential?: boolean;
}

export function decideEgress(
  policy: EgressPolicy,
  target: EgressTarget,
  context: EgressDecisionContext = {}
): EgressDecision {
  const denied = (reason: NonNullable<EgressDecision["reason"]>): EgressDecision => ({ allowed: false, reason });
  if (context.carriesCredential === true && context.scheme !== "https:" && !isLoopbackHost(target.host)) {
    return denied("EGRESS_INSECURE_SCHEME");
  }
  if (policy.denyAlways.some((rule) => matches(rule, target))) return denied("EGRESS_DENIED");
  if (!policy.allow.some((rule) => matches(rule, target))) return denied("EGRESS_DENIED");
  const resolved = context.resolvedAddress;
  if (resolved !== undefined && isForbiddenAddress(resolved)) {
    const explicitLoopback = isPrivateAddress(target.host) && target.host.toLowerCase() === resolved.toLowerCase();
    if (!explicitLoopback) return denied("EGRESS_PRIVATE_ADDRESS");
  }
  return { allowed: true };
}

export type DnsResolver = (host: string) => string | Promise<string>;

export interface DnsGate {
  readonly policy: EgressPolicy;
  lookup(host: string): Promise<string>;
}

export function createDnsGate(policy: EgressPolicy, resolver: DnsResolver = (host) => host): DnsGate {
  return {
    policy,
    async lookup(host: string): Promise<string> {
      if (policy.denyAlways.some((rule) => rule.host === host)) throw new Error("DNS_DENIED");
      if (!policy.allow.some((rule) => rule.host === host)) throw new Error("DNS_DENIED");
      return resolver(host);
    },
  };
}

export const MAX_EGRESS_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([300, 301, 302, 303, 307, 308]);
const BODYLESS_REDIRECT_STATUSES = new Set([301, 302, 303]);

export const CREDENTIAL_QUERY_PARAMS: readonly string[] = Object.freeze([
  "key",
  "api_key",
  "apikey",
  "token",
  "access_token",
  "refresh_token",
  "x-goog-api-key",
  "code",
  "sig",
  "signature",
  "credential",
]);

const CREDENTIAL_HEADER_PATTERN = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-goog-api-key|x-zeta-token|api-key|token|secret|credential)|(auth|secret|credential)$/i;

export function stripCredentialHeaders(headers: Headers): void {
  for (const name of [...headers.keys()]) {
    if (CREDENTIAL_HEADER_PATTERN.test(name)) headers.delete(name);
  }
}

export function stripCredentialQueryParams(url: URL): void {
  for (const name of [...url.searchParams.keys()]) {
    const normalized = name.toLowerCase();
    if (CREDENTIAL_QUERY_PARAMS.includes(normalized) || /^(x-.+-(key|token)|.*(secret|credential))$/i.test(normalized)) {
      url.searchParams.delete(name);
    }
  }
}

type HeaderInput = ConstructorParameters<typeof Headers>[0];

function carriesCredentialMaterial(url: string, headers?: HeaderInput): boolean {
  const parsed = new URL(url);
  const queryCredential = [...parsed.searchParams.keys()].some((name) =>
    CREDENTIAL_QUERY_PARAMS.includes(name.toLowerCase()) ||
    /^(x-.+-(key|token)|.*(secret|credential))$/i.test(name.toLowerCase())
  );
  if (queryCredential) return true;
  const candidate = headers instanceof Headers ? headers : new Headers(headers);
  return [...candidate.keys()].some((name) => CREDENTIAL_HEADER_PATTERN.test(name));
}

function credentialContext(url: string, headers: HeaderInput | undefined, credentialBound: boolean): EgressDecisionContext {
  return {
    scheme: new URL(url).protocol,
    carriesCredential: credentialBound || carriesCredentialMaterial(url, headers),
  };
}

interface OutboundRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: RequestInit["body"];
  readonly signal: RequestInit["signal"];
  readonly rest: Omit<RequestInit, "body" | "headers" | "method" | "signal">;
}

function readOutboundRequest(input: Parameters<typeof fetch>[0], init?: RequestInit): OutboundRequest {
  const request = input instanceof Request ? input : undefined;
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const headers = new Headers(request?.headers);
  if (init?.headers !== undefined) {
    for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
  }
  const rest = { ...init };
  delete rest.body;
  delete rest.headers;
  delete rest.method;
  delete rest.signal;
  return {
    url,
    method: init?.method ?? request?.method ?? "GET",
    headers,
    body: init?.body !== undefined ? init.body : request?.body ?? undefined,
    signal: init?.signal !== undefined ? init.signal : request?.signal ?? undefined,
    rest,
  };
}

export interface EgressHopRecord {
  readonly ts: number;
  readonly hop: number;
  readonly host: string;
  readonly port: number;
  readonly decision: "allowed" | "denied";
  readonly reason?: string;
}

export interface PinnedTarget {
  readonly host: string;
  readonly address: string;
  readonly port: number;
}

export interface EgressTransport {
  (url: string, init: RequestInit, pinned: PinnedTarget): Promise<Response>;
}

export interface EgressGatewayOptions {
  readonly policy: EgressPolicy;
  readonly fetch: typeof fetch;
  readonly dns?: DnsGate;
  readonly credentialBound?: boolean;
  readonly transport?: EgressTransport;
  readonly requirePinnedAddress?: boolean;
  readonly onHop?: (record: EgressHopRecord) => void;
}

export interface EgressGateway {
  readonly policy: EgressPolicy;
  fetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response>;
  assert(url: string, headers?: HeaderInput): void;
}

export function createEgressGateway(options: EgressGatewayOptions): EgressGateway {
  if (typeof options.fetch !== "function") throw new Error("INVALID_EGRESS_FETCH");
  const policy = options.policy;
  const dns = options.dns ?? createDnsGate(policy);
  const onHop = options.onHop;

  function assert(url: string, headers?: HeaderInput): void {
    const target = resolveEgressTarget(url);
    const decision = decideEgress(policy, target, credentialContext(url, headers, options.credentialBound === true));
    if (!decision.allowed) throw new Error(decision.reason ?? "EGRESS_DENIED");
    onHop?.({ ts: Date.now(), hop: 0, host: target.host, port: target.port, decision: "allowed" });
  }

  function checkHop(url: string, headers: Headers, hop: number): void {
    const target = resolveEgressTarget(url);
    const decision = decideEgress(policy, target, credentialContext(url, headers, options.credentialBound === true));
    if (!decision.allowed) {
      onHop?.({ ts: Date.now(), hop, host: target.host, port: target.port, decision: "denied", reason: decision.reason });
      throw new Error(decision.reason ?? "EGRESS_DENIED");
    }
    onHop?.({ ts: Date.now(), hop, host: target.host, port: target.port, decision: "allowed" });
  }

  return {
    policy,
    assert,
    async fetch(input, init) {
      const outbound = readOutboundRequest(input, init);
      let url = outbound.url;
      let method = outbound.method;
      let body = outbound.body;
      let origin = new URL(url).origin;

      for (let hop = 0; hop <= MAX_EGRESS_REDIRECTS; hop += 1) {
        checkHop(url, outbound.headers, hop);
        const hopTarget = resolveEgressTarget(url);
        let address: string;
        try {
          address = await dns.lookup(hopTarget.host);
        } catch (error) {
          onHop?.({
            ts: Date.now(), hop, host: hopTarget.host, port: hopTarget.port,
            decision: "denied", reason: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
        const addressDecision = decideEgress(policy, hopTarget, { resolvedAddress: address });
        if (!addressDecision.allowed) {
          onHop?.({
            ts: Date.now(), hop, host: hopTarget.host, port: hopTarget.port,
            decision: "denied", reason: addressDecision.reason,
          });
          throw new Error(addressDecision.reason ?? "EGRESS_DENIED");
        }
        const pinned = isIP(address) !== 0;
        if (!pinned && options.requirePinnedAddress === true) {
          onHop?.({
            ts: Date.now(), hop, host: hopTarget.host, port: hopTarget.port,
            decision: "denied", reason: "EGRESS_DNS_UNPINNED",
          });
          throw new Error("EGRESS_DNS_UNPINNED");
        }

        const hopInit: RequestInit & { duplex?: string } = {
          ...outbound.rest,
          method,
          headers: outbound.headers,
          redirect: "manual",
        };
        if (body !== undefined) {
          hopInit.body = body;
          if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) hopInit.duplex = "half";
        }
        if (outbound.signal !== undefined) hopInit.signal = outbound.signal;
        let transportUrl = url;
        let pinnedTarget: PinnedTarget | undefined;
        if (pinned) {
          const parsed = new URL(url);
          const authority = parsed.host;
          parsed.hostname = isIP(address) === 6 ? "[" + address + "]" : address;
          transportUrl = parsed.toString();
          const hopHeaders = new Headers(hopInit.headers);
          if (!hopHeaders.has("host")) hopHeaders.set("host", authority);
          hopInit.headers = hopHeaders;
          (hopInit as RequestInit & { servername?: string }).servername = hopTarget.host;
          pinnedTarget = { host: hopTarget.host, address, port: hopTarget.port };
        }
        const response = options.transport !== undefined && pinnedTarget !== undefined
          ? await options.transport(transportUrl, hopInit, pinnedTarget)
          : await options.fetch(transportUrl, hopInit);
        const location = response.headers.get("location");
        if (!REDIRECT_STATUSES.has(response.status) || location === null || location.length === 0) return response;
        if (hop === MAX_EGRESS_REDIRECTS) throw new Error("EGRESS_REDIRECT_LIMIT");
        void response.body?.cancel();

        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new Error("EGRESS_REDIRECT_INVALID");
        }
        if (next.protocol !== "http:" && next.protocol !== "https:") throw new Error("EGRESS_REDIRECT_SCHEME");
        if (next.origin !== origin) {
          stripCredentialHeaders(outbound.headers);
          stripCredentialQueryParams(next);
        }
        if (BODYLESS_REDIRECT_STATUSES.has(response.status) && method !== "GET" && method !== "HEAD") {
          method = "GET";
          body = undefined;
          outbound.headers.delete("content-length");
          outbound.headers.delete("content-type");
        }
        url = next.toString();
        origin = next.origin;
      }
      throw new Error("EGRESS_REDIRECT_LIMIT");
    },
  };
}
