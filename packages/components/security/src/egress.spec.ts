import { describe, expect, test } from "bun:test";
import {
  assertEgressAllowed,
  createEgressPolicy,
  decideEgress,
  isEgressAllowed,
} from "./egress";

describe("T-21 egress", () => {
  test("默认拒绝：仅白名单目标放行", () => {
    const policy = createEgressPolicy({ allow: [{ host: "api.example.com", port: 443 }] });
    expect(policy.defaultAction).toBe("deny");
    expect(isEgressAllowed(policy, { host: "api.example.com", port: 443 })).toBe(true);
    expect(isEgressAllowed(policy, { host: "unknown.example", port: 443 })).toBe(false);
  });

  test("端口不匹配即拒绝", () => {
    const policy = createEgressPolicy({ allow: [{ host: "api.example.com", port: 443 }] });
    expect(isEgressAllowed(policy, { host: "api.example.com", port: 80 })).toBe(false);
  });

  test("平台 denyAlways 压过用户 allow", () => {
    const policy = createEgressPolicy({
      allow: [{ host: "169.254.169.254", port: 80 }],
      denyAlways: [{ host: "169.254.169.254", port: 80 }],
    });
    expect(isEgressAllowed(policy, { host: "169.254.169.254", port: 80 })).toBe(false);
  });

  test("共享裁决拒绝携带凭据的非安全 scheme，https 才放行", () => {
    const policy = createEgressPolicy({ allow: [{ host: "api.example.com", port: 80 }, { host: "api.example.com", port: 443 }] });
    expect(decideEgress(policy, { host: "api.example.com", port: 80 }, { scheme: "http:", carriesCredential: true }))
      .toEqual({ allowed: false, reason: "EGRESS_INSECURE_SCHEME" });
    expect(decideEgress(policy, { host: "api.example.com", port: 443 }, { scheme: "https:", carriesCredential: true }))
      .toEqual({ allowed: true });
    expect(decideEgress(policy, { host: "api.example.com", port: 80 }, { scheme: "http:", carriesCredential: true, resolvedAddress: "127.0.0.1" }).reason)
      .toBe("EGRESS_INSECURE_SCHEME");
  });

  test("本机 loopback 控制面允许明文承载凭据", () => {
    const policy = createEgressPolicy({ allow: [{ host: "127.0.0.1", port: 4310 }] });
    expect(decideEgress(policy, { host: "127.0.0.1", port: 4310 }, { scheme: "http:", carriesCredential: true }))
      .toEqual({ allowed: true });
  });

  test("assertEgressAllowed 拒绝时抛 EGRESS_DENIED", () => {
    const policy = createEgressPolicy({ allow: [{ host: "api.example.com", port: 443 }] });
    expect(() => assertEgressAllowed(policy, { host: "evil.example", port: 443 })).toThrow("EGRESS_DENIED");
    expect(() => assertEgressAllowed(policy, { host: "api.example.com", port: 443 })).not.toThrow();
  });
});