import { createHash, timingSafeEqual } from "node:crypto";


export const MIN_CONTROL_TOKEN_CHARS = 32;

export interface TokenVerifierDeps {
  readonly equal?: (left: Uint8Array, right: Uint8Array) => boolean;
}

export interface TokenVerifier {
  readonly hash: string;
  verify(candidate: unknown): boolean;
}

export function hashControlToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function defaultEqual(left: Uint8Array, right: Uint8Array): boolean {
  return timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

export function createTokenVerifierFromHash(hash: string, deps: TokenVerifierDeps = {}): TokenVerifier {
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) throw new Error("DAEMON_TOKEN_HASH_INVALID");
  const expected = Buffer.from(hash, "hex");
  const equal = deps.equal ?? defaultEqual;
  return {
    hash,
    verify(candidate) {
      const digest = hashControlToken(typeof candidate === "string" ? candidate : "\u0000invalid-candidate");
      const matched = equal(Buffer.from(digest, "hex"), expected);
      return typeof candidate === "string" && matched;
    },
  };
}

export function createTokenVerifier(token: string, deps: TokenVerifierDeps = {}): TokenVerifier {
  if (typeof token !== "string" || token.length === 0) throw new Error("DAEMON_TOKEN_REQUIRED");
  if (token.length < MIN_CONTROL_TOKEN_CHARS) throw new Error("DAEMON_TOKEN_WEAK");
  return createTokenVerifierFromHash(hashControlToken(token), deps);
}
