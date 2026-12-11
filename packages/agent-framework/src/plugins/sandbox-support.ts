
type SandboxState = "active" | "degraded" | "unsupported";

export interface PluginSystemSandbox {
  readonly state: SandboxState;
  readonly platform: NodeJS.Platform;
  readonly platformLimited: boolean;
  readonly mechanism: string | null;
  readonly reason: string;
}

export function pluginSystemSandbox(platform: NodeJS.Platform = process.platform): PluginSystemSandbox {
  if (platform === "win32") {
    return {
      state: "unsupported",
      platform,
      platformLimited: true,
      mechanism: null,
      reason:
        "PLATFORM_LIMITED: Windows 无 seccomp/jail；无进程内系统沙箱 API/native addon，Job Object 仅能经 PowerShell 进程外 P/Invoke 且不完整限制 fs/network，AppContainer 需打包身份；不可信插件在普通子进程 vm 内求值，失败关闭，禁止声明 active（权威证据：reports/sandbox-feasibility.md）",
    };
  }
  return {
    state: "unsupported",
    platform,
    platformLimited: false,
    mechanism: null,
    reason:
      "NO_REAL_SYSTEM_SANDBOX: 未接入 bwrap/seccomp/microvm；不可信插件在普通子进程 vm 内求值，失败关闭（权威证据：reports/sandbox-feasibility.md）",
  };
}
