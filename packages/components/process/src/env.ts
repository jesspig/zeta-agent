/** 子进程只继承最小环境；任何未列名的键（含凭据与 NODE_OPTIONS）在边界被剥离。 */
export const MINIMAL_ENV_ALLOWLIST: readonly string[] = Object.freeze([
  "PATH",
  "SystemRoot",
  "SystemDrive",
  "WINDIR",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
]);

export interface FilterProcessEnvOptions {
  readonly allowlist?: readonly string[];
}

export function filterProcessEnv(
  source: Readonly<Record<string, string | undefined>>,
  options: FilterProcessEnvOptions = {},
): Record<string, string> {
  const allow = new Set(
    (options.allowlist ?? MINIMAL_ENV_ALLOWLIST).map((key) => key.toUpperCase()),
  );
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (!allow.has(key.toUpperCase())) continue;
    env[key] = value;
  }
  return env;
}
