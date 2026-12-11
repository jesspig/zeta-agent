import { computeStableConfigDigest } from "./config-digest";
import { hostTarget } from "./build-plan";

export interface AgentRuntimeLike {
  readonly target?: string;
  readonly rootFiber: { readonly state: { readonly kind: string } };
  readonly profile: string;
  readonly manifest: unknown;
  readonly protocol?: { readonly session?: { readonly id?: string } };
}

export interface RuntimeProbeSource {
  readonly target: string;
  readiness(): boolean;
  liveness(): boolean;
  configDigest(): string;
}

export function createRuntimeProbeSource(runtime: AgentRuntimeLike): RuntimeProbeSource {
  const target = runtime.target ?? hostTarget() ?? "linux-x64";
  const state = () => runtime.rootFiber.state.kind;
  return {
    target,
    readiness: () => state() === "ACTIVE",
    liveness: () => {
      const kind = state();
      return kind !== "DISPOSED" && kind !== "FAILED";
    },
    configDigest: () =>
      computeStableConfigDigest({
        target,
        profile: runtime.profile,
        manifest: runtime.manifest,
      }),
  };
}
