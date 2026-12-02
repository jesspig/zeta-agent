import type { CapabilityReportMap } from "@zeta-agent/capabilities/probe";
import type { AssemblyProfile } from "./builtins";
import type { CapabilityDiagnostic, CapabilityState } from "./manifest";

/** profile 声明对应的真实后端档位；只有 local-safe 收敛，其余是可运行的 local-full。 */
export type AssemblyBackendProfile = "local-safe" | "local-full";

export interface ProfilePolicy {
  readonly profile: AssemblyProfile;
  readonly backend: AssemblyBackendProfile;
  /** 真实 shell 执行器是否在档位中启用（只描述暴露范围）。 */
  readonly shell: boolean;
  /** 档位是否使用持久 SessionStore。 */
  readonly persistentSession: boolean;
  /** 档位是否安装真实资源 coeffect/watcher。 */
  readonly resourceWatcher: boolean;
  /** 档位是否安装真实 session control 服务。 */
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
      profile + ": backend=" + backend + ", shell=" + (values.shell ? "enabled" : "disabled") + ", session=" + (values.persistentSession ? "persistent" : "memory") + ", watcher=" + (values.resourceWatcher ? "installed" : "not-installed"),
  };
}

/** 声明表只描述安装范围；manifest、runtime 装配与能力诊断的真实状态一律来自报告。 */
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
  if (found === undefined) throw new Error("INVALID_PROFILE: " + profile);
  return found;
}

/** 同一份报告是唯一状态来源；只有声明而无报告时是 pending，绝不把声明当状态。 */
export function diagnoseProfilePolicy(profile: AssemblyProfile, reports: CapabilityReportMap = {}): readonly CapabilityDiagnostic[] {
  const current = policyForProfile(profile);
  const id = "profile:" + profile;
  const report = reports[id] ?? reports[profile];
  const state: CapabilityState = report === undefined ? "pending" : report.state;
  return [{
    id,
    state,
    reason: report === undefined
      ? current.reason + "；声明未探测，失败关闭"
      : current.reason + "；状态来自报告：" + report.reason,
    ...(report === undefined
      ? { evidence: [{ source: "policy", detail: "declaration-only", ok: false }] }
      : { evidence: report.evidence }),
  }];
}
