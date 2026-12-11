import { decideEgress, defaultHash, resolveEgressTarget, type EgressPolicy, type EgressTarget } from "@zeta-agent/security";

export const stableHash = defaultHash;

function deriveEgressTarget(args: Readonly<Record<string, unknown>>): EgressTarget | undefined {
  const target = args.target;
  if (typeof target === "object" && target !== null) {
    const record = target as { readonly host?: unknown; readonly port?: unknown };
    if (typeof record.host === "string" && record.host.length > 0 && typeof record.port === "number") {
      return { host: record.host, port: record.port };
    }
  }
  const hostPort = args.host;
  if (typeof hostPort === "string" && hostPort.length > 0 && typeof args.port === "number") {
    return { host: hostPort, port: args.port };
  }
  for (const key of ["url", "endpoint", "baseUrl", "hostname", "domain", "server"] as const) {
    const value = args[key];
    if (typeof value !== "string" || value.length === 0) continue;
    try {
      return resolveEgressTarget(value.includes("://") ? value : `https://${value}`);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export type EgressVerdict =
  | { readonly status: "none" }
  | { readonly status: "allowed"; readonly target: EgressTarget }
  | { readonly status: "denied"; readonly reason?: string };

export function checkEgress(args: Readonly<Record<string, unknown>>, policy: EgressPolicy): EgressVerdict {
  const hasNetworkArg = typeof args.url === "string" || (typeof args.target === "object" && args.target !== null);
  if (!hasNetworkArg) return { status: "none" };
  const target = deriveEgressTarget(args);
  if (target === undefined) return { status: "denied" };
  const decision = decideEgress(policy, target);
  return decision.allowed ? { status: "allowed", target } : { status: "denied", reason: decision.reason };
}
