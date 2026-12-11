import type { CapabilityEvidence, CapabilityState } from "@zeta-agent/capabilities/probe";
export type { CapabilityState } from "@zeta-agent/capabilities/probe";
import { type ResourceType } from "../resources/registry";
import {
  builtinsForProfile,
  resolveAssemblyProfile,
  type AssemblyProfile,
} from "./builtins";

export interface CapabilityDiagnostic {
  readonly id: string;
  readonly state: CapabilityState;
  readonly reason: string;
  readonly evidence?: readonly CapabilityEvidence[];
}

export interface InstalledResource {
  readonly id: string;
  readonly type: ResourceType;
  readonly scope: "agent" | "project";
  readonly relativePath: string;
}

export interface AssemblyManifest {
  readonly profile: AssemblyProfile;
  readonly plugins: readonly string[];
  readonly tools: readonly string[];
  readonly services: readonly string[];
  readonly session: readonly string[];
  readonly modes: readonly string[];
  readonly resources: readonly InstalledResource[];
  readonly diagnostics: readonly CapabilityDiagnostic[];
  readonly generation: number;
}

export interface AssemblyManifestOptions {
  readonly profile?: string | AssemblyProfile;
  readonly resources?: readonly InstalledResource[];
  readonly diagnostics?: readonly CapabilityDiagnostic[];
  readonly generation?: number;
}

export function createAssemblyManifest(options: AssemblyManifestOptions = {}): AssemblyManifest {
  const profile = resolveAssemblyProfile(options.profile);
  const plugins = builtinsForProfile(profile);
  const pick = (kind: "tool" | "service" | "session" | "mode"): readonly string[] =>
    plugins.filter((plugin) => plugin.kind === kind).map((plugin) => plugin.name);
  const ids = plugins.map((plugin) => plugin.id);

  return {
    profile,
    plugins: ids,
    tools: pick("tool"),
    services: pick("service"),
    session: pick("session"),
    modes: pick("mode"),
    resources: [...(options.resources ?? [])],
    diagnostics: [...(options.diagnostics ?? [])],
    generation: options.generation ?? 1,
  };
}
