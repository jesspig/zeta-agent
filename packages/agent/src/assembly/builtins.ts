
export type AssemblyProfile =
  | "local-safe"
  | "local-full"
  | "daemon"
  | "remote"
  | "multi-tenant";

export const ASSEMBLY_PROFILES: readonly AssemblyProfile[] = Object.freeze([
  "local-safe",
  "local-full",
  "daemon",
  "remote",
  "multi-tenant",
]);

export type BuiltinKind = "tool" | "service" | "session" | "mode";

export interface BuiltinPlugin {
  readonly id: string;
  readonly kind: BuiltinKind;
  readonly name: string;
  readonly profiles: readonly AssemblyProfile[];
}

const ALL: readonly AssemblyProfile[] = Object.freeze([...ASSEMBLY_PROFILES]);
const FULL: readonly AssemblyProfile[] = Object.freeze(
  ASSEMBLY_PROFILES.filter((profile) => profile !== "local-safe")
);
const CONTROL: readonly AssemblyProfile[] = Object.freeze(["daemon", "remote", "multi-tenant"]);

export const BUILTIN_PLUGINS: readonly BuiltinPlugin[] = Object.freeze([
  { id: "builtin:read", kind: "tool", name: "read", profiles: ALL },
  { id: "builtin:bash", kind: "tool", name: "bash", profiles: ALL },
  { id: "builtin:powershell", kind: "tool", name: "powershell", profiles: ALL },
  { id: "builtin:write", kind: "tool", name: "write", profiles: ALL },
  { id: "builtin:edit", kind: "tool", name: "edit", profiles: ALL },
  { id: "builtin:ls", kind: "tool", name: "ls", profiles: ALL },
  { id: "builtin:grep", kind: "tool", name: "grep", profiles: ALL },
  { id: "builtin:find", kind: "tool", name: "find", profiles: ALL },
  { id: "skills:registry", kind: "service", name: "skills:registry", profiles: ALL },
  { id: "service:prompts:registry", kind: "service", name: "prompts:registry", profiles: FULL },
  { id: "service:themes:registry", kind: "service", name: "themes:registry", profiles: FULL },
  { id: "service:resources:watcher", kind: "service", name: "resources:watcher", profiles: FULL },
  { id: "service:session:control", kind: "service", name: "session:control", profiles: CONTROL },
  { id: "session:store", kind: "session", name: "session:store", profiles: ALL },
  { id: "mode:interactive", kind: "mode", name: "interactive", profiles: ALL },
  { id: "mode:print", kind: "mode", name: "print", profiles: ALL },
  { id: "mode:json", kind: "mode", name: "json", profiles: ALL },
  { id: "mode:rpc", kind: "mode", name: "rpc", profiles: ALL },
]);

export function resolveAssemblyProfile(
  value: string | undefined,
  fallback: AssemblyProfile = "local-safe"
): AssemblyProfile {
  if (value === undefined || value.length === 0) return fallback;
  if ((ASSEMBLY_PROFILES as readonly string[]).includes(value)) return value as AssemblyProfile;
  throw new Error(`INVALID_PROFILE: ${value}`);
}

export function builtinsForProfile(profile: AssemblyProfile): readonly BuiltinPlugin[] {
  if (!(ASSEMBLY_PROFILES as readonly string[]).includes(profile)) {
    throw new Error(`INVALID_PROFILE: ${profile}`);
  }
  return BUILTIN_PLUGINS.filter((plugin) => plugin.profiles.includes(profile));
}

export function builtinIdsForProfile(profile: AssemblyProfile = "local-safe"): readonly string[] {
  return builtinsForProfile(profile).map((plugin) => plugin.id);
}
