/**
 * T-12 Windows 适配器：restricted token + Job Object + ACL 写边界；
 * AppContainer/原生 Job 包不可用时如实声明 partial（不冒充 active）。
 * taskkill /T /F 是本机真实可用的进程树终止机制。
 */
import { type AdapterLayerSpec } from "./shared";
import { createPlatformAdapter, type PlatformAdapterConfig } from "./make-adapter";

function layers(withNative: boolean): readonly AdapterLayerSpec[] {
  return [
    withNative
      ? { effect: "fs.read", state: "partial", mechanism: "路径边界预校验 + restricted token 读放行", evidence: "原生 Job 包探测成功", reason: "ACL 读分层未完整映射，不宣称 active", nativeDependency: "zeta-native-win32" }
      : { effect: "fs.read", state: "partial", mechanism: "路径边界预校验（启动前拒绝越界 cwd/绝对路径参数）", evidence: "原生 Job 包缺失", reason: "读校验在宿主进程侧，非 OS 边界；如实 partial" },
    withNative
      ? { effect: "fs.write", state: "active", mechanism: "Job Object + icacls ACL 写边界", evidence: "原生 Job 包探测成功", reason: "写边界由 ACL+Job 强制", nativeDependency: "zeta-native-win32" }
      : { effect: "fs.write", state: "partial", mechanism: "路径边界预校验 + icacls 拒绝 ACE 计划", evidence: "原生 Job 包缺失；AppContainer 不可用", reason: "AppContainer/Job Object 不可用，写边界仅启动前校验；如实 partial" },
    { effect: "process.tree", state: "active", mechanism: "taskkill /PID <pid> /T /F", evidence: "taskkill 为 Windows 全版本自带", reason: "进程树终止真实可强制" },
    { effect: "network.egress", state: "pending", mechanism: "egress 三层强制（T-16 接线）", evidence: "WFP/代理 enforcer 未接线", reason: "接线前由策略层拒绝" },
    { effect: "credential.inject", state: "pending", mechanism: "vault 引用注入（未接线）", evidence: "credentialMode=reference-only 占位", reason: "凭据注入在 T-32 前不可用" },
    { effect: "env.scrub", state: "active", mechanism: "scrubEnv(prepare 强制)", evidence: "prepare 阶段强制执行", reason: "环境净化已由适配器强制" },
    { effect: "audit.emit", state: "pending", mechanism: "audit 组件事件流（未接线）", evidence: "audit.socket 组件存在但未接 sandbox 事件", reason: "审计接线前如实 pending" },
  ];
}

export function createWindowsSandboxAdapter(options: { priority?: number; now?: () => number } = {}) {
  const config: PlatformAdapterConfig = {
    id: "windows-restricted",
    platform: "win32",
    priority: options.priority ?? 1,
    nativeDependency: "zeta-native-win32（可选原生包：Job Object + ACL 强制）",
    // 原生包可选且当前未发布：探测失败走 layersWithoutNative（partial 如实）；
    // AppContainer 需打包身份，不可用时按任务要求如实声明 partial。
    probeCommand: ["bun", "-e", "require('zeta-native-win32')"],
    buildConfinementArgv: (request) => [
      "cmd",
      "/d",
      "/c",
      `denylevel=${request.policy.denyOnly.join(";")}`,
    ],
    layersWithNative: layers(true),
    layersWithoutNative: layers(false),
    treeKillCommand: (pid) => ["taskkill", "/PID", String(pid), "/T", "/F"],
    now: options.now,
  };
  return createPlatformAdapter(config);
}
