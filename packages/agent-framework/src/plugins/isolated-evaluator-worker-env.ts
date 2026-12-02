import { filterProcessEnv, MINIMAL_ENV_ALLOWLIST } from "@zeta-agent/process";

const PLUGIN_WORKER_ENV_KEYS = new Map(MINIMAL_ENV_ALLOWLIST.map((key) => [key.toUpperCase(), key]));

/** 子进程只继承最小白名单；显式 env 也走同一过滤路径。 */
export function buildPluginWorkerEnv(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const filtered = filterProcessEnv(overrides ?? process.env, { allowlist: MINIMAL_ENV_ALLOWLIST });
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(filtered)) {
    if (value === undefined) continue;
    env[PLUGIN_WORKER_ENV_KEYS.get(key.toUpperCase()) ?? key] = value;
  }
  return env;
}
