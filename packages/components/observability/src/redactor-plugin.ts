import { redact, type RedactRule } from "./index";

export const DEFAULT_REDACT_RULES: readonly RedactRule[] = Object.freeze([
  {
    match: /\b(api[_-]?key|token|password|authorization|cookie|credential)\b\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi,
    replace: "$1=<redacted>",
  },
  { match: /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, replace: "Bearer <redacted>" },
  { match: /\bsk-[A-Za-z0-9_-]{16,}/g, replace: "[REDACTED]" },
]);

export interface RedactorPluginOptions {
  readonly extraRules?: readonly RedactRule[];
  readonly onEvent?: (handler: (payload: unknown) => unknown) => () => void;
  readonly onLog?: (handler: (value: string) => string) => () => void;
}

export interface RedactorPlugin {
  readonly rules: readonly RedactRule[];
  redact(value: string): string;
  install(): () => void;
  assertNoCredentialInLabels(labels: Readonly<Record<string, string>>): void;
}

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
        const sensitive = /\b(api[_-]?key|token|password|authorization|cookie|credential|secret)\b/i;
        if (sensitive.test(key) || /^sk-[A-Za-z0-9_-]{16,}/.test(value) || /^Bearer\s+/.test(value)) {
          throw new Error(`CREDENTIAL_IN_LABEL: ${key}`);
        }
      }
    },
  };
}

export function redactSensitive(value: string, extra: readonly RedactRule[] = []): string {
  return redact(value, [...DEFAULT_REDACT_RULES, ...extra]);
}
