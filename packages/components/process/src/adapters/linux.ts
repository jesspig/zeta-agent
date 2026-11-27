/**
 * T-12 Linux 适配器：bwrap unshare-all + ro-bind + tmpfs；seccomp denylist 与
 * Landlock 路径白名单在原生依赖就绪前如实声明 pending/degraded，不冒充 active。
 */
import { type AdapterLayerSpec } from "./shared";
import { createPlatformAdapter, type PlatformAdapterConfig } from "./make-adapter";

function layers(withNative: boolean): readonly AdapterLayerSpec[] {
  return [
    withNative
      ? { effect: "fs.read", state: "active", mechanism: "bwrap --ro-bind / /", evidence: "bwrap 探测成功；只读根绑定", reason: "只读参考层由 bwrap 强制", nativeDependency: "bwrap" }
      : { effect: "fs.read", state: "degraded", mechanism: "路径边界预校验", evidence: "bwrap 缺失", reason: "仅启动前路径校验，无 OS 只读强制" },
    withNative
      ? { effect: "fs.write", state: "partial", mechanism: "bwrap tmpfs + Landlock 白名单", evidence: "bwrap 探测成功；Landlock 内核支持未验证", reason: "Landlock 生效前不宣称 active", nativeDependency: "bwrap" }
      : { effect: "fs.write", state: "degraded", mechanism: "路径边界预校验", evidence: "bwrap 缺失", reason: "仅启动前路径校验，无 OS 写边界" },
    withNative
      ? { effect: "process.tree", state: "active", mechanism: "--die-with-parent --new-session + kill -pgid", evidence: "bwrap 探测成功；新会话进程组", reason: "进程组树终止可强制", nativeDependency: "bwrap" }
      : { effect: "process.tree", state: "partial", mechanism: "句柄 kill + kill -pgid", evidence: "bwrap 缺失", reason: "无 die-with-parent 兜底" },
    { effect: "network.egress", state: "pending", mechanism: "egress 三层强制（T-16 接线）", evidence: "--unshare-net 已声明，enforcer 未接线", reason: "接线前由策略层拒绝，不宣称网络隔离 active" },
    { effect: "credential.inject", state: "pending", mechanism: "vault 引用注入（未接线）", evidence: "credentialMode=reference-only 占位", reason: "凭据注入在 T-32 前不可用" },
    { effect: "env.scrub", state: "active", mechanism: "scrubEnv(prepare 强制)", evidence: "prepare 阶段强制执行", reason: "环境净化已由适配器强制" },
    { effect: "audit.emit", state: "pending", mechanism: "audit 组件事件流（未接线）", evidence: "audit.socket 组件存在但未接 sandbox 事件", reason: "审计接线前如实 pending" },
  ];
}

export function createLinuxSandboxAdapter(options: { priority?: number; now?: () => number } = {}) {
  const config: PlatformAdapterConfig = {
    id: "linux-bwrap",
    platform: "linux",
    priority: options.priority ?? 1,
    nativeDependency: "bwrap",
    probeCommand: ["bwrap", "--version"],
    buildConfinementArgv: (request) => [
      "bwrap",
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--ro-bind",
      "/",
      "/",
      "--tmpfs",
      "/tmp",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--clearenv",
      // seccomp denylist 经 fd 传入：由 prepare 阶段生成并在此占位（T-16/原生包就绪前如实 pending）
      `--deny-only=${request.policy.denyOnly.join(",")}`,
    ],
    layersWithNative: layers(true),
    layersWithoutNative: layers(false),
    treeKillCommand: (pid) => ["kill", "-TERM", `-${pid}`],
    now: options.now,
  };
  return createPlatformAdapter(config);
}
