import { resolveAssemblyProfile, type AssemblyProfile } from "@zeta-agent/agent";

export type CliMode = "tui" | "headless" | "json" | "rpc" | "daemon" | "remote";

export interface CliArgs {
  readonly mode: CliMode;
  readonly prompt?: string;
  readonly help: boolean;
  readonly version: boolean;
  /** 产品 profile；local-safe 默认，local-full 显式 opt-in。 */
  readonly profile: AssemblyProfile;
  /** 打印统一装配的能力诊断后退出（不加载 TUI、不发模型请求）。 */
  readonly capabilities: boolean;
  /** 插件热重载目录；可重复指定，变更后不重启进程即生效。 */
  readonly watchDirs: readonly string[];
  /** daemon/remote 控制面令牌；缺省时由 ZETA_DAEMON_TOKEN 提供。 */
  readonly token?: string;
  /** remote 模式的 daemon HTTP 端点。 */
  readonly endpoint?: string;
  /** T-38：有序配置覆盖（`--patch <key>=<value>`，可重复；后者覆盖前者）。 */
  readonly patchLayer: readonly string[];
  /** T-38：打印派生配置后退出（复用 deriveConfig/dumpConfig，不加载 TUI）。 */
  readonly dumpConfig: boolean;
}

const MODE_FLAGS: Readonly<Record<string, CliMode>> = {
  "--headless": "headless",
  "--print": "headless",
  "--json": "json",
  "--rpc": "rpc",
  "--daemon": "daemon",
  "--remote": "remote",
};

const INFO_FLAGS: Readonly<Record<string, string>> = Object.freeze({
  "--help": "help",
  "-h": "help",
  "--version": "version",
  "-v": "version",
  "--capabilities": "capabilities",
  "--dump-config": "dump-config",
});

function rejectCombination(first: string, second: string, kind: string): never {
  throw new Error(`MUTUALLY_EXCLUSIVE_FLAGS: ${first} 与 ${second} 不能同时使用（${kind}）`);
}

export function parseArgs(argv: readonly string[]): CliArgs {
  let mode: CliMode = "tui";
  let help = false;
  let version = false;
  let capabilities = false;
  let profile: string | undefined;
  let token: string | undefined;
  let endpoint: string | undefined;
  const watchDirs: string[] = [];
  const patchLayer: string[] = [];
  let dumpConfig = false;
  let modeFlag: string | undefined;
  let infoFlag: string | undefined;
  const promptParts: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    const info = INFO_FLAGS[arg];
    if (info !== undefined) {
      if (infoFlag !== undefined) rejectCombination(infoFlag, arg, "只能选择一个退出动作标志");
      infoFlag = arg;
      if (info === "help") help = true;
      else if (info === "version") version = true;
      else if (info === "capabilities") capabilities = true;
      else dumpConfig = true;
      continue;
    }
    if (arg === "--patch") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.startsWith("--")) throw new Error("PATCH_VALUE_REQUIRED");
      if (!value.includes("=")) throw new Error("PATCH_FORMAT_INVALID");
      patchLayer.push(value);
      index += 1;
      continue;
    }
    if (arg === "--profile") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.startsWith("--")) throw new Error("PROFILE_VALUE_REQUIRED");
      profile = value;
      index += 1;
      continue;
    }
    if (arg === "--watch") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.startsWith("--")) throw new Error("WATCH_DIR_REQUIRED");
      watchDirs.push(value);
      index += 1;
      continue;
    }
    if (arg === "--token" || arg === "--endpoint") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.startsWith("--")) {
        throw new Error(arg === "--token" ? "TOKEN_VALUE_REQUIRED" : "ENDPOINT_VALUE_REQUIRED");
      }
      if (arg === "--token") token = value;
      else endpoint = value;
      index += 1;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(MODE_FLAGS, arg)) {
      if (modeFlag !== undefined) rejectCombination(modeFlag, arg, "每次调用只能选择一个运行模式");
      modeFlag = arg;
      mode = MODE_FLAGS[arg] as CliMode;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`UNKNOWN_OPTION: ${arg}`);
    }
    promptParts.push(arg);
  }

  return {
    mode,
    prompt: promptParts.length > 0 ? promptParts.join(" ") : undefined,
    help,
    version,
    profile: resolveAssemblyProfile(profile),
    capabilities,
    watchDirs,
    patchLayer,
    dumpConfig,
    ...(token === undefined ? {} : { token }),
    ...(endpoint === undefined ? {} : { endpoint }),
  };
}
