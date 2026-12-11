import { createOutboundClient, egressRuleFromUrl, type OutboundClient } from "@zeta-agent/components";

export function createConnectionOutbound(
  endpoint: string,
  fetchImpl: typeof fetch = globalThis.fetch
): OutboundClient {
  if (typeof endpoint !== "string" || endpoint.length === 0) throw new Error("REMOTE_ENDPOINT_REQUIRED");
  return createOutboundClient({
    egress: { allow: [egressRuleFromUrl(endpoint)] },
    fetch: fetchImpl,
  });
}

export function createDefaultDenyOutbound(fetchImpl: typeof fetch = globalThis.fetch): OutboundClient {
  return createOutboundClient({ egress: { allow: [] }, fetch: fetchImpl });
}
