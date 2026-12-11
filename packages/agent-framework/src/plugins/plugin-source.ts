import { createHash } from "node:crypto";

export interface PluginSource {
  readonly kind: "PluginSource";
  readonly name: string;
  readonly source: string;
  readonly digest: string;
  readonly trusted: boolean;
  readonly version?: string;
  readonly origin?: string;
  readonly capabilities?: readonly string[];
  readonly limits?: EvaluateLimits;
}

export interface EvaluateLimits {
  readonly timeoutMs?: number;
  readonly invokeTimeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly maxContributions?: number;
  readonly maxSourceChars?: number;
  readonly maxOldSpaceMb?: number;
}

export const DEFAULT_EVALUATE_LIMITS: EvaluateLimits = Object.freeze({
  timeoutMs: 2000,
  invokeTimeoutMs: 2000,
  maxOutputBytes: 1024 * 1024,
  maxContributions: 200,
  maxSourceChars: 256 * 1024,
  maxOldSpaceMb: 128,
});

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

export function pluginSourceDigest(source: string): string {
  return `sha256:${createHash("sha256").update(source, "utf8").digest("hex")}`;
}

export function verifyPluginSourceDigest(
  source: PluginSource,
  limits: EvaluateLimits = DEFAULT_EVALUATE_LIMITS
): void {
  if (source === null || typeof source !== "object") throw new Error("PLUGIN_SOURCE_INVALID");
  if (typeof source.source !== "string") throw new Error("PLUGIN_SOURCE_INVALID");
  if (typeof source.digest !== "string") throw new Error("PLUGIN_DIGEST_INVALID");
  if (!DIGEST_PATTERN.test(source.digest)) throw new Error("PLUGIN_DIGEST_INVALID_FORMAT");
  if (typeof source.name !== "string" || source.name.length === 0) throw new Error("PLUGIN_SOURCE_NAME_INVALID");
  const maxChars = limits.maxSourceChars ?? DEFAULT_EVALUATE_LIMITS.maxSourceChars!;
  if (source.source.length === 0 || source.source.length > maxChars) throw new Error("PLUGIN_SOURCE_LENGTH_INVALID");
  if (pluginSourceDigest(source.source) !== source.digest) throw new Error("PLUGIN_DIGEST_MISMATCH");
}

export function createPluginSource(
  name: string,
  source: string,
  options: {
    readonly trusted?: boolean;
    readonly version?: string;
    readonly origin?: string;
    readonly capabilities?: readonly string[];
    readonly limits?: EvaluateLimits;
  } = {}
): PluginSource {
  return {
    kind: "PluginSource",
    name,
    source,
    digest: pluginSourceDigest(source),
    trusted: options.trusted === true,
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  };
}
