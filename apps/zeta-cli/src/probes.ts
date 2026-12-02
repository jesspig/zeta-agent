import { createCapabilityProber } from "@zeta-agent/agent";
import {
  createRuntimeProbeSource,
  hostTarget,
  start,
  type AgentRuntimeLike,
  type DeployConfig,
  type DeployHandle,
} from "@zeta-agent/deploy";

export const PROBE_NAMES = ["readiness", "liveness", "configDigest", "capability"] as const;
export type ProbeName = (typeof PROBE_NAMES)[number];

interface CapabilitySnapshot {
  readonly state: string;
  readonly reason: string;
  readonly evidence: readonly { readonly source: string; readonly detail: string; readonly ok: boolean }[];
  readonly observedAt: number;
}
type CapabilitySnapshots = Readonly<Record<string, CapabilitySnapshot>>;

interface CapabilityProbeHandle extends DeployHandle {
  readonly capabilityReports: CapabilitySnapshots;
  readonly probeCapability: (capability: string) => CapabilitySnapshot;
}

export function createProbeHandle(
  runtime: AgentRuntimeLike,
  config: DeployConfig = { target: hostTarget() ?? "linux-x64" }
): CapabilityProbeHandle {
  const handle = start("local", config, { runtime: createRuntimeProbeSource(runtime) });
  // 只用本地真实执行/子进程/临时文件/fixture，不访问外网。
  const prober = createCapabilityProber();
  return Object.assign(handle, {
    capabilityReports: prober.probeAll() as CapabilitySnapshots,
    probeCapability: (capability: string) => prober.probeCapability(capability) as CapabilitySnapshot,
  });
}

/** RPC 探针帧与 T-10 的 control 协议并列，互不冒充对方结果。 */
export function handleProbeFrame(handle: DeployHandle, line: string): string | undefined {
  let frame: unknown;
  try {
    frame = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof frame !== "object" || frame === null) return undefined;
  const record = frame as Record<string, unknown>;
  if (record.type !== "probe" || typeof record.probe !== "string") return undefined;

  const probe = record.probe;
  if (!(PROBE_NAMES as readonly string[]).includes(probe)) {
    return JSON.stringify({ type: "probe.result", probe, error: "UNKNOWN_PROBE" });
  }
  if (probe === "capability") {
    const enhanced = handle as Partial<CapabilityProbeHandle>;
    const reports = enhanced.capabilityReports ?? (createCapabilityProber().probeAll() as CapabilitySnapshots);
    const probeCapability = enhanced.probeCapability ??
      ((capability: string) => createCapabilityProber().probeCapability(capability) as CapabilitySnapshot);
    const requested = typeof record.capability === "string" ? record.capability : undefined;
    const value = requested === undefined ? reports : probeCapability(requested);
    return JSON.stringify({ type: "probe.result", probe, capability: requested ?? null, value });
  }
  const value =
    probe === "readiness" ? handle.readiness() : probe === "liveness" ? handle.liveness() : handle.configDigest();
  return JSON.stringify({ type: "probe.result", probe, value });
}
