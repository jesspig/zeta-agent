import type { AssemblyProfile } from "./builtins";
import type { CapabilityDiagnostic, CapabilityState } from "./manifest";

/** profile 声明对应的真实后端档位；只有 local-safe 收敛，其余是可运行的 local-full。 */
export type AssemblyBackendProfile = "local-safe" | "local-full";

export interface ProfilePolicy {
  readonly profile: AssemblyProfile;
  readonly backend: AssemblyBackendProfile;
  /** 真实 shell 执行器是否启用（local-full 后端提供）。 */
  readonly shell: boolean;
  /** 默认使用持久 SessionStore，而不是内存 stub。 */
  readonly persistentSession: boolean;
  /** 按 profile 安装真实资源 coeffect/watcher。 */
  readonly resourceWatcher: boolean;
  /** 安装真实 session control 服务（跨进程控制面）。 */
  readonly sessionControl: boolean;
  readonly tenantMode: "single-tenant" | "multi-tenant";
  readonly reason: string;
}

function policy(
  profile: AssemblyProfile,
  values: Omit<ProfilePolicy, "profile" | "reason"> & { reason?: string }
): ProfilePolicy {
  const backend = values.backend;
  return {
    profile,
    ...values,
    reason:
      values.reason ??
      `${profile}: backend=${backend}, shell=${values.shell ? "active" : "disabled"}, session=${values.persistentSession ? "persistent" : "memory"}, watcher=${values.resourceWatcher ? "installed" : "not-installed"}`,
  };
}

/** 单一真源：manifest、runtime 装配与能力诊断都读取此表。 */
export const PROFILE_POLICY: Readonly<Record<AssemblyProfile, ProfilePolicy>> = Object.freeze({
  "local-safe": policy("local-safe", {
    backend: "local-safe",
    shell: false,
    persistentSession: false,
    resourceWatcher: false,
    sessionControl: false,
    tenantMode: "single-tenant",
  }),
  "local-full": policy("local-full", {
    backend: "local-full",
    shell: true,
    persistentSession: true,
    resourceWatcher: true,
    sessionControl: false,
    tenantMode: "single-tenant",
  }),
  daemon: policy("daemon", {
    backend: "local-full",
    shell: true,
    persistentSession: true,
    resourceWatcher: true,
    sessionControl: true,
    tenantMode: "single-tenant",
  }),
  remote: policy("remote", {
    backend: "local-full",
    shell: true,
    persistentSession: true,
    resourceWatcher: true,
    sessionControl: true,
    tenantMode: "single-tenant",
  }),
  "multi-tenant": policy("multi-tenant", {
    backend: "local-full",
    shell: true,
    persistentSession: true,
    resourceWatcher: true,
    sessionControl: true,
    tenantMode: "multi-tenant",
  }),
});

export function policyForProfile(profile: AssemblyProfile): ProfilePolicy {
  const found = PROFILE_POLICY[profile];
  if (found === undefined) throw new Error(`INVALID_PROFILE: ${profile}`);
  return found;
}

export function diagnoseProfilePolicy(profile: AssemblyProfile): readonly CapabilityDiagnostic[] {
  const current = policyForProfile(profile);
  const state: CapabilityState = "active";
  const diagnostics: CapabilityDiagnostic[] = [
    { id: `profile:${profile}`, state, reason: current.reason },
  ];
  return diagnostics;
}
