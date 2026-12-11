import { withCredentialFetch, type CredentialBoundaryRef } from "./credentials";
import {
  createDnsGate,
  createEgressGateway,
  createEgressPolicy,
  resolveEgressTarget,
  type DnsGate,
  type EgressGateway,
  type EgressPolicy,
  type EgressPolicyOptions,
  type EgressRule,
  type EgressTransport,
  type EgressHopRecord,
} from "./egress";

export function egressRuleFromUrl(url: string): EgressRule {
  const target = resolveEgressTarget(url);
  return { host: target.host, port: target.port };
}

export interface OutboundClientOptions {
  readonly egress: EgressPolicy | EgressPolicyOptions;
  readonly fetch: typeof fetch;
  readonly dns?: DnsGate;
  readonly transport?: EgressTransport;
  readonly requirePinnedAddress?: boolean;
  readonly onHop?: (record: EgressHopRecord) => void;
  readonly credential?: CredentialBoundaryRef;
  readonly credentialBound?: boolean;
}

export interface OutboundClient {
  readonly policy: EgressPolicy;
  readonly gateway: EgressGateway;
  fetch: typeof fetch;
}

function toPolicy(egress: EgressPolicy | EgressPolicyOptions): EgressPolicy {
  if ("defaultAction" in egress) return egress;
  return createEgressPolicy(egress);
}

export function createOutboundClient(options: OutboundClientOptions): OutboundClient {
  if (typeof options.fetch !== "function") throw new Error("INVALID_OUTBOUND_FETCH");
  const policy = toPolicy(options.egress);
  const dns = options.dns ?? createDnsGate(policy);
  const gateway = createEgressGateway({
    policy,
    fetch: options.fetch,
    dns,
    credentialBound: options.credential !== undefined || options.credentialBound === true,
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.requirePinnedAddress === undefined ? {} : { requirePinnedAddress: options.requirePinnedAddress }),
    ...(options.onHop === undefined ? {} : { onHop: options.onHop }),
  });
  const credentialFetch = options.credential === undefined
    ? gateway.fetch
    : withCredentialFetch(options.credential.broker, options.credential.handle, gateway.fetch as typeof fetch);
  const gatedFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (policy.allow.length === 0) {
      throw new Error("EGRESS_DENIED: EGRESS_ALLOW_REQUIRED 未配置任何 allow 规则，出站默认拒绝；请显式配置允许的目标");
    }
    return credentialFetch(input, init);
  }) as typeof fetch;
  return { policy, gateway, fetch: gatedFetch as typeof fetch };
}

export interface ResolveOutboundOptions {
  readonly outbound?: OutboundClient;
  readonly egress?: EgressPolicy | EgressPolicyOptions;
  readonly fetch: typeof fetch;
  readonly dns?: DnsGate;
  readonly credentialBound?: boolean;
  readonly transport?: EgressTransport;
  readonly requirePinnedAddress?: boolean;
  readonly onHop?: (record: EgressHopRecord) => void;
}

export function resolveOutboundFetch(options: ResolveOutboundOptions): typeof fetch {
  if (options.outbound !== undefined) return options.outbound.fetch;
  return createOutboundClient({
    egress: options.egress ?? createEgressPolicy(),
    fetch: options.fetch,
    ...(options.dns === undefined ? {} : { dns: options.dns }),
    ...(options.credentialBound === undefined ? {} : { credentialBound: options.credentialBound }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.requirePinnedAddress === undefined ? {} : { requirePinnedAddress: options.requirePinnedAddress }),
    ...(options.onHop === undefined ? {} : { onHop: options.onHop }),
  }).fetch;
}
