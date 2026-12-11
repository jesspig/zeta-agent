import { computeConfigDigest } from "./canonical";

export const VOLATILE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "session",
  "sessionId",
  "sessionID",
  "pid",
  "processId",
  "processID",
  "generation",
  "startedAt",
  "startTime",
  "nonce",
  "leaseId",
]);

export function stripVolatileFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripVolatileFields(item));
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date || value instanceof Map || value instanceof Set) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (VOLATILE_CONFIG_KEYS.has(key)) continue;
    result[key] = stripVolatileFields(item);
  }
  return result;
}

export function computeStableConfigDigest(config: Readonly<Record<string, unknown>>): string {
  return computeConfigDigest(stripVolatileFields(config) as Record<string, unknown>);
}

export function computeDaemonConfigDigest(
  deploy: Readonly<Record<string, unknown>>,
  runtimeDigest: string
): string {
  return computeStableConfigDigest({ deploy, runtime: runtimeDigest });
}
