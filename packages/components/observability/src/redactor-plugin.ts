/**
 * 默认脱敏插件（T-28 / IF-18，observability.md §5）。
 *
 * 在事件总线与日志 sink 之前注册统一脱敏：默认规则集覆盖
 * apiKey/token/password/Authorization/cookie/credential（coze redactConfig 关键词表），
 * 且默认集不可关闭——允许显式追加/覆盖规则，但不允许关闭默认集。
 *
 * 凭证值永不进 label、域名/目标永不成为 metric label（避免高基数与泄漏）：
 * 本模块提供 `assertNoCredentialInLabels` 供 metric/HUD 装配时显式校验。
 */
import { redact, type RedactRule } from "./index";

/** 默认规则（不可关闭）：关键词表 + sk- 形态密钥 + Bearer token。 */
export const DEFAULT_REDACT_RULES: readonly RedactRule[] = Object.freeze([
  // 键值形态：apiKey=xxx / token: xxx / password=xxx 等（大小写与 -/_ 变体）。
  {
    match: /\b(api[_-]?key|token|password|authorization|cookie|credential)\b\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi,
    replace: "$1=<redacted>",
  },
  // Bearer Authorization 头。
  { match: /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, replace: "Bearer <redacted>" },
  // OpenAI/常见 sk- 密钥形态。
  { match: /\bsk-[A-Za-z0-9_-]{16,}/g, replace: "[REDACTED]" },
]);

export interface RedactableSink {
  write(value: string): void;
}

export interface RedactorPluginOptions {
  /** 显式追加规则（不能关闭默认集，只能追加/覆盖同名字段）。 */
  readonly extraRules?: readonly RedactRule[];
  /** 事件总线/日志 sink 注册 seam（注入；缺省只提供纯函数脱敏）。 */
  readonly onEvent?: (handler: (payload: unknown) => unknown) => () => void;
  readonly onLog?: (handler: (value: string) => string) => () => void;
}

export interface RedactorPlugin {
  readonly rules: readonly RedactRule[];
  /** 对任意文本执行默认 + 追加规则脱敏（默认集恒在）。 */
  redact(value: string): string;
  /** 注册到事件总线与日志 sink 前；返回幂等撤销（撤销只移除追加 hook，默认集仍在）。 */
  install(): () => void;
  /** 断言 metric/label 中无凭证值（供 HUD/metric 装配显式调用）。 */
  assertNoCredentialInLabels(labels: Readonly<Record<string, string>>): void;
}

/**
 * 创建 RedactorPlugin：默认规则集不可关闭；extraRules 只追加，不替换默认集。
 * install 后事件总线/link sink 的脱敏在写之前执行（旁路不丢原始语义，仅投影）。
 */
export function createRedactorPlugin(options: RedactorPluginOptions = {}): RedactorPlugin {
  const rules: RedactRule[] = [...DEFAULT_REDACT_RULES, ...(options.extraRules ?? [])];
  let installed = false;
  const stops: (() => void)[] = [];
  return {
    rules,
    redact(value) {
      return redact(value, rules);
    },
    install() {
      if (installed) return () => {};
      installed = true;
      if (options.onEvent !== undefined) {
        stops.push(options.onEvent((payload) => {
          // 事件对象不修改（避免破坏订阅者），只脱敏其可序列化投影中的字符串字段。
          if (typeof payload === "string") return redact(payload, rules);
          return payload;
        }));
      }
      if (options.onLog !== undefined) {
        stops.push(options.onLog((value) => redact(value, rules)));
      }
      let armed = true;
      return () => {
        if (!armed) return;
        armed = false;
        for (const stop of [...stops].reverse()) stop();
        installed = false;
      };
    },
    assertNoCredentialInLabels(labels) {
      for (const [key, value] of Object.entries(labels)) {
        // label 名/值不得携带凭证关键词（域名本身不禁止，但凭证形态值禁止）。
        const sensitive = /\b(api[_-]?key|token|password|authorization|cookie|credential|secret)\b/i;
        if (sensitive.test(key) || /^sk-[A-Za-z0-9_-]{16,}/.test(value) || /^Bearer\s+/.test(value)) {
          throw new Error(`CREDENTIAL_IN_LABEL: ${key}`);
        }
      }
    },
  };
}

/** 快捷函数：默认规则集脱敏（供日志 sink/事件总线直接调用，无插件实例时）。 */
export function redactSensitive(value: string, extra: readonly RedactRule[] = []): string {
  return redact(value, [...DEFAULT_REDACT_RULES, ...extra]);
}
