import { describe, expect, test } from "bun:test";
import {
  DEFAULT_REDACT_RULES,
  createRedactorPlugin,
  redactSensitive,
} from "./redactor-plugin";

/**
 * T-28 / AC-28：默认路径无明文凭证；覆盖规则需显式声明。
 */

describe("T-28 默认脱敏与 RedactorPlugin", () => {
  test("默认规则集覆盖六类关键词 + sk- 密钥 + Bearer", () => {
    expect(DEFAULT_REDACT_RULES.length).toBeGreaterThanOrEqual(3);
    const samples = [
      "apiKey=abc123secret",
      "token: xyz789",
      "password=hunter2",
      "Authorization: Bearer abc.def.ghi",
      "cookie=session=abcd",
      "credential: SUPERSECRET",
      "sk-abcdefghijklmnopqrstuvwxyz123456",
    ];
    for (const sample of samples) {
      const out = redactSensitive(sample);
      expect(out).not.toContain("abc123secret");
      expect(out).not.toContain("hunter2");
      expect(out).not.toContain("SUPERSECRET");
      expect(out).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/);
    }
  });

  test("默认集不可关闭：extraRules 只追加，不移除默认规则", () => {
    const plugin = createRedactorPlugin({ extraRules: [{ match: "CUSTOM", replace: "<custom>" }] });
    expect(plugin.rules.length).toBe(DEFAULT_REDACT_RULES.length + 1);
    expect(plugin.redact("apiKey=abc123secret CUSTOM")).toContain("<redacted>");
    expect(plugin.redact("apiKey=abc123secret CUSTOM")).toContain("<custom>");
    // 无 extraRules 的插件仍带全部默认规则（不是空集）。
    expect(createRedactorPlugin().rules.length).toBe(DEFAULT_REDACT_RULES.length);
  });

  test("install 在事件总线与日志 sink 前注册脱敏；撤销幂等且默认集仍在", () => {
    const events: ((payload: unknown) => unknown)[] = [];
    const logs: ((value: string) => string)[] = [];
    const plugin = createRedactorPlugin({
      onEvent: (h) => { events.push(h); return () => { events.splice(events.indexOf(h), 1); }; },
      onLog: (h) => { logs.push(h); return () => { logs.splice(logs.indexOf(h), 1); }; },
    });
    const stop = plugin.install();
    expect(events).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]!("apiKey=abc123secret")).not.toContain("abc123secret");
    expect(events[0]!("token: xyz789")).not.toContain("xyz789");
    stop();
    expect(events).toHaveLength(0);
    expect(logs).toHaveLength(0);
    // 撤销后默认脱敏能力仍在（只是不再挂在总线上）。
    expect(plugin.redact("password=hunter2")).not.toContain("hunter2");
  });

  test("请求摘要脱敏：URL 中的 key 与 Authorization 头都不留明文", () => {
    const secret = "sk-request-summary-secret";
    const summary = `POST https://api.example.com/v1/chat?key=${secret} Authorization=Bearer ${secret}`;
    const redacted = redactSensitive(summary);
    expect(redacted.includes(secret)).toBe(false);
    expect(redacted).toContain("<redacted>");
    expect(redacted).toContain("[REDACTED]");
  });

  test("凭证不进 label：assertNoCredentialInLabels 检测并拒绝", () => {
    const plugin = createRedactorPlugin();
    expect(() => plugin.assertNoCredentialInLabels({ host: "api.example.com", stage: "call" })).not.toThrow();
    expect(() => plugin.assertNoCredentialInLabels({ apiKey: "abc" })).toThrow(/CREDENTIAL_IN_LABEL/);
    expect(() => plugin.assertNoCredentialInLabels({ token: "abc" })).toThrow(/CREDENTIAL_IN_LABEL/);
    expect(() => plugin.assertNoCredentialInLabels({ trace: "sk-abcdefghijklmnopqrstuvwxyz" })).toThrow(/CREDENTIAL_IN_LABEL/);
    // 域名可作为普通 label（不是凭证）。
    expect(() => plugin.assertNoCredentialInLabels({ domain: "api.example.com" })).not.toThrow();
  });
});
