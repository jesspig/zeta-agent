import { describe, expect, test } from "bun:test";
import {
  createTokenVerifier,
  createTokenVerifierFromHash,
  hashControlToken,
  type TokenVerifierDeps,
} from "./token";

describe("T-16 daemon token 哈希与常数时间比较", () => {
  test("仅保存 SHA-256 摘要，摘要不含明文 token", () => {
    const token = "super-secret-token-for-control-plane-000001";
    const verifier = createTokenVerifier(token);
    expect(verifier.hash).toBe(hashControlToken(token));
    expect(verifier.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(verifier.hash).not.toContain("super-secret-token");
    expect(() => createTokenVerifierFromHash("not-a-digest")).toThrow("DAEMON_TOKEN_HASH_INVALID");
  });

  test("正确 token 放行；错误 token、错误长度与非字符串一律拒绝", () => {
    const token = "alpha-token-for-control-plane-00000001";
    const verifier = createTokenVerifier(token);
    expect(verifier.verify(token)).toBe(true);
    expect(verifier.verify("beta-token!!")).toBe(false);
    expect(verifier.verify("a")).toBe(false);
    expect(verifier.verify(null)).toBe(false);
    expect(verifier.verify(42)).toBe(false);
  });

  test("弱 token 被拒绝，无法用短 token 启动控制面", () => {
    expect(() => createTokenVerifier("")).toThrow("DAEMON_TOKEN_REQUIRED");
    expect(() => createTokenVerifier("short")).toThrow("DAEMON_TOKEN_WEAK");
    expect(() => createTokenVerifier("a".repeat(31))).toThrow("DAEMON_TOKEN_WEAK");
    expect(createTokenVerifier("a".repeat(32)).verify("a".repeat(32))).toBe(true);
  });

  test("所有候选都走注入的常数时间比较，且比较双方均为 32 字节哈希", () => {
    const calls: Array<{ left: number; right: number }> = [];
    const verifierToken = "constant-time-token-for-control-plane-0001";
    const deps: TokenVerifierDeps = {
      equal(left, right) {
        calls.push({ left: left.byteLength, right: right.byteLength });
        // 用与 token 内容无关的返回值，证明结果完全依赖比较器。
        return left.byteLength === 17;
      },
    };
    const verifier = createTokenVerifier(verifierToken, deps);
    expect(verifier.verify(verifierToken)).toBe(false);
    expect(verifier.verify("wrong-token")).toBe(false);
    expect(verifier.verify(undefined)).toBe(false);
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.left === 32 && call.right === 32)).toBe(true);

    const permissive = createTokenVerifier(verifierToken, { equal: () => true });
    expect(permissive.verify(verifierToken)).toBe(true);
  });
});
