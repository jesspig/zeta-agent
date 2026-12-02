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

/** URL → 目标（含协议默认端口）；所有网络调用必须先归一化成这个结构再过门禁。 */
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

/** 仅本机 loopback 控制面允许明文承载凭据；非本机目标仍必须 https。 */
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

/** 解析结果中的私网/保留地址（含 IPv4-mapped IPv6）一律视为禁用地址。 */
export function isForbiddenAddress(address: string): boolean {
  const value = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped !== null && mapped[1] !== undefined) return isPrivateAddress(mapped[1]);
  if (isPrivateAddress(value)) return true;
  if (isIP(value) !== 4) return false;
  const octets = value.split(".").map(Number);
  const first = octets[0];
  const second = octets[1];
  // 0/8、192.0.0/24、198.18/15、组播与保留段都不能成为出站连接目标。
  return first === 0 || first === 192 && second === 0 ||
    first === 198 && (second === 18 || second === 19) || (first ?? -1) >= 224;
}

/** 参数级门禁与数据面共用的裁决结果；reason 只在拒绝时给出。 */
export interface EgressDecision {
  readonly allowed: boolean;
  readonly reason?: "EGRESS_DENIED" | "EGRESS_PRIVATE_ADDRESS" | "EGRESS_INSECURE_SCHEME";
}

export interface EgressDecisionContext {
  /** DNS 解析出的 IP；数据面用它做二次裁决并把连接绑定到该地址。 */
  readonly resolvedAddress?: string;
  /** 当前跳的 URL scheme；携带凭据时只有 https 或本机 loopback 控制面才是安全传输。 */
  readonly scheme?: string;
  /** 请求头或查询串是否携带凭据；由唯一网关从每个请求计算后传入。 */
  readonly carriesCredential?: boolean;
}

/** 唯一策略裁决函数：凭据明文传输优先拒绝，随后 denyAlways、allow 与解析地址裁决。 */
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
    // 仅当策略显式允许该私网目标本身（本地 fixture / loopback collector）时才放行。
    const explicitLoopback = isPrivateAddress(target.host) && target.host.toLowerCase() === resolved.toLowerCase();
    if (!explicitLoopback) return denied("EGRESS_PRIVATE_ADDRESS");
  }
  return { allowed: true };
}

export type DnsResolver = (host: string) => string | Promise<string>;

export interface DnsGate {
  readonly policy: EgressPolicy;
  /** 未放行的主机在调用 resolver 之前就被拒绝（DNS 默认拒绝）。 */
  lookup(host: string): Promise<string>;
}

export function createDnsGate(policy: EgressPolicy, resolver: DnsResolver = (host) => host): DnsGate {
  return {
    policy,
    async lookup(host: string): Promise<string> {
      // DNS 层只按主机名判定：平台 deny 优先，未被 allow 覆盖的主机一律不解析。
      if (policy.denyAlways.some((rule) => rule.host === host)) throw new Error("DNS_DENIED");
      if (!policy.allow.some((rule) => rule.host === host)) throw new Error("DNS_DENIED");
      return resolver(host);
    },
  };
}

/** 最大跟随跳数：超过即失败关闭，不把无界重定向链交给底层 fetch。 */
export const MAX_EGRESS_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([300, 301, 302, 303, 307, 308]);
const BODYLESS_REDIRECT_STATUSES = new Set([301, 302, 303]);

/** 查询串中携带凭据的参数名；跨 origin 时一律移除，不接受大小写变体绕过。 */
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

/** 跨 origin 时移除请求头中的凭证；保留与身份无关的普通头。 */
export function stripCredentialHeaders(headers: Headers): void {
  for (const name of [...headers.keys()]) {
    if (CREDENTIAL_HEADER_PATTERN.test(name)) headers.delete(name);
  }
}

/** 跨 origin 时移除查询串中的绑定参数，保留非凭证参数。 */
export function stripCredentialQueryParams(url: URL): void {
  for (const name of [...url.searchParams.keys()]) {
    const normalized = name.toLowerCase();
    if (CREDENTIAL_QUERY_PARAMS.includes(normalized) || /^(x-.+-(key|token)|.*(secret|credential))$/i.test(normalized)) {
      url.searchParams.delete(name);
    }
  }
}

type HeaderInput = ConstructorParameters<typeof Headers>[0];

/** 凭据可能藏在请求头或查询串；统一供共享裁决判定，不让任何一条路径单独放行。 */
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

/** 把 string/URL/Request 统一拆成可逐跳重建的请求部件，避免 Request 输入丢失 method/headers/body。 */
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

/** 单跳审计记录（T-16 步骤 4）：逐跳策略裁决可核查，拒绝与放行都留痕。 */
export interface EgressHopRecord {
  readonly ts: number;
  readonly hop: number;
  readonly host: string;
  readonly port: number;
  readonly decision: "allowed" | "denied";
  /** denied 时的拒绝原因（EGRESS_DENIED / DNS_DENIED / EGRESS_ENFORCER_FAILED 等）。 */
  readonly reason?: string;
}

/** 已解析并裁决通过的连接目标；transport 必须用 address 建连，不得重新解析 host。 */
export interface PinnedTarget {
  readonly host: string;
  readonly address: string;
  readonly port: number;
}

/** 可选的受控传输层：显式注入后，连接由 address 决定，SNI/Host 仍保留原主机名。 */
export interface EgressTransport {
  (url: string, init: RequestInit, pinned: PinnedTarget): Promise<Response>;
}

export interface EgressGatewayOptions {
  readonly policy: EgressPolicy;
  readonly fetch: typeof fetch;
  readonly dns?: DnsGate;
  /** 凭据由边界在网关之后注入时也必须按非安全 scheme 失败关闭。 */
  readonly credentialBound?: boolean;
  readonly transport?: EgressTransport;
  /** 生产装配开启：resolver 未返回可连接的 IP 字面量即失败关闭。 */
  readonly requirePinnedAddress?: boolean;
  /** 逐跳审计：每跳策略裁决后回调；缺省无审计（调用方装配时显式提供）。 */
  readonly onHop?: (record: EgressHopRecord) => void;
}

export interface EgressGateway {
  readonly policy: EgressPolicy;
  /** 唯一出站入口：每一跳都重新解析目标并过共享裁决与 DNS，失败在底层 fetch 之前抛错。 */
  fetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response>;
  assert(url: string, headers?: HeaderInput): void;
}

/**
 * 数据面单一门禁：返回的 gateway 不持有底层 fetch 引用，调用方无法从对象上取得逃生口；
 * 重定向改为手动跟随，30x 的每一跳都重新走 resolve → decideEgress → DNS 绑定。
 * DNS 解析默认走 createDnsGate，因此没有显式 allow 规则时连解析都不会发生。
 */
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
          // 解析结果必须留下并被绑定到本跳连接，不能由底层 fetch 再解析一次。
          address = await dns.lookup(hopTarget.host);
        } catch (error) {
          // DNS 层拒绝同样逐跳留痕：默认拒绝不是静默失败。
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
          // 阻断底层 fetch 的自动跟随：重定向必须由本门禁逐跳重验后再发起。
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
