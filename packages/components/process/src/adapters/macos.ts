/**
 * T-12 macOS 适配器：sandbox-exec seatbelt profile（deny file-write* + workspace 子路径放行），
 * VFS 分层按只读参考校正；网络/凭据/审计接线前如实 pending。
 */
import { type AdapterLayerSpec } from "./shared";
import { createPlatformAdapter, type PlatformAdapterConfig } from "./make-adapter";

function buildProfile(request: { policy: { workspaceRoots: readonly string[]; denyOnly: readonly string[] } }): string {
  const writeRoots = request.policy.workspaceRoots.map((root) => root.replace(/"/g, '\\"'));
  const denied = request.policy.denyOnly.map((path) => path.replace(/"/g, '\\"'));
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    ...denied.map((path) => `(deny file-read* file-write* (subpath "${path}"))`),
    ...writeRoots.map((root) => `(allow file-write* (subpath "${root}"))`),
  ].join(" ");
}

function layers(withNative: boolean): readonly AdapterLayerSpec[] {
  return [
    withNative
      ? { effect: "fs.read", state: "active", mechanism: "seatbelt deny file-read*（denyOnly）+ 只读参考 VFS", evidence: "sandbox-exec 探测成功", reason: "读边界由 seatbelt 强制", nativeDependency: "sandbox-exec" }
      : { effect: "fs.read", state: "degraded", mechanism: "路径边界预校验", evidence: "sandbox-exec 缺失", reason: "仅启动前路径校验" },
    withNative
      ? { effect: "fs.write", state: "partial", mechanism: "seatbelt deny file-write* + workspace 子路径放行", evidence: "profile 生成于 prepare", reason: "VFS 分层未完整映射，不宣称 active", nativeDependency: "sandbox-exec" }
      : { effect: "fs.write", state: "degraded", mechanism: "路径边界预校验", evidence: "sandbox-exec 缺失", reason: "仅启动前路径校验" },
    withNative
      ? { effect: "process.tree", state: "active", mechanism: "新进程组 + kill -pgid", evidence: "sandbox-exec 探测成功", reason: "进程组树终止可强制", nativeDependency: "sandbox-exec" }
      : { effect: "process.tree", state: "partial", mechanism: "句柄 kill + kill -pgid", evidence: "sandbox-exec 缺失", reason: "无会话兜底" },
    { effect: "network.egress", state: "pending", mechanism: "egress 三层强制（T-16 接线）", evidence: "seatbelt network 规则未接线", reason: "接线前由策略层拒绝" },
    { effect: "credential.inject", state: "pending", mechanism: "vault 引用注入（未接线）", evidence: "credentialMode=reference-only 占位", reason: "凭据注入在 T-32 前不可用" },
    { effect: "env.scrub", state: "active", mechanism: "scrubEnv(prepare 强制)", evidence: "prepare 阶段强制执行", reason: "环境净化已由适配器强制" },
    { effect: "audit.emit", state: "pending", mechanism: "audit 组件事件流（未接线）", evidence: "audit.socket 组件存在但未接 sandbox 事件", reason: "审计接线前如实 pending" },
  ];
}

export function createMacosSandboxAdapter(options: { priority?: number; now?: () => number } = {}) {
  const config: PlatformAdapterConfig = {
    id: "macos-sandbox-exec",
    platform: "darwin",
    priority: options.priority ?? 1,
    nativeDependency: "sandbox-exec",
    probeCommand: ["/usr/bin/sandbox-exec", "-p", "(deny default)", "/usr/bin/true"],
    buildConfinementArgv: (request) => ["/usr/bin/sandbox-exec", "-p", buildProfile(request)],
    layersWithNative: layers(true),
    layersWithoutNative: layers(false),
    treeKillCommand: (pid) => ["kill", "-TERM", `-${pid}`],
    now: options.now,
  };
  return createPlatformAdapter(config);
}
