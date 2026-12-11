import { builtinToolDefinitions, type ToolDefinition, type ToolResourceLimits } from "../tools/builtins";
import { createAssemblyManifest } from "../assembly/manifest";
import { builtinIdsForProfile } from "../assembly/builtins";
import type { AgentContext } from "./context";
import type { AgentOptions } from "./types.agent";
import type { PermissionPolicy } from "../plugins/permissions/policy";
import { createEgressPolicy, type EgressPolicy, type EgressTarget, type ExecutionBackend, type StructuredExecutionBackend } from "@zeta-agent/security";

export const DEFAULT_ASSEMBLY: readonly string[] = builtinIdsForProfile("local-safe");

export function listAssembly(): readonly string[] {
  return [...DEFAULT_ASSEMBLY];
}

export const DEFAULT_EMISSION_TOOLS: readonly string[] = Object.freeze([
  "write",
  "edit",
  "bash",
  "powershell",
]);

export function defaultPermissionPolicy(emissionTools: readonly string[]): PermissionPolicy {
  return {
    kind: "rule",
    rule: { effect: "ASK", tool: [...emissionTools], reason: "EMISSION_CONFIRM_REQUIRED" },
  };
}

function builtinTools(options: {
  readonly securityBackend: ExecutionBackend;
  readonly allowedDirectories: readonly string[];
  readonly structuredBackend?: StructuredExecutionBackend;
  readonly toolLimits?: ToolResourceLimits;
  readonly egressPolicy?: EgressPolicy;
  readonly egressTarget?: EgressTarget;
  readonly shellLimits?: AgentOptions["shellLimits"];
}): ToolDefinition[] {
  return [
    ...builtinToolDefinitions({
      securityBackend: options.securityBackend,
      allowedDirectories: options.allowedDirectories,
      ...(options.structuredBackend === undefined ? {} : { structuredBackend: options.structuredBackend }),
      ...(options.toolLimits === undefined ? {} : { limits: options.toolLimits }),
      ...(options.egressPolicy === undefined ? {} : { egress: options.egressPolicy }),
      ...(options.egressTarget === undefined ? {} : { egressTarget: options.egressTarget }),
      ...(options.shellLimits?.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.shellLimits.maxOutputBytes }),
      ...(options.shellLimits?.maxCpuMs === undefined ? {} : { maxCpuMs: options.shellLimits.maxCpuMs }),
      ...(options.shellLimits?.maxRuntimeMs === undefined ? {} : { maxRuntimeMs: options.shellLimits.maxRuntimeMs }),
    }),
  ];
}

export function setupToolAssembly(ctx: AgentContext): void {
  const { options } = ctx;
  ctx.toolDefinitions = ctx.includeBuiltins
    ? builtinTools({
        securityBackend: ctx.securityBackend,
        allowedDirectories: ctx.allowedDirectories,
        structuredBackend: ctx.structuredBackend,
        toolLimits: options.toolLimits,
        egressPolicy: options.egressPolicy ?? createEgressPolicy(),
        egressTarget: options.egressTarget,
        shellLimits: options.shellLimits,
      })
    : [];
  ctx.contributions = ctx.includeBuiltins
    ? ctx.toolDefinitions.map((tool) => ({ kind: "tool", tool }))
    : [];
  const defaultManifest = createAssemblyManifest({ profile: ctx.assemblyProfile });
  ctx.serviceNames = options.services ?? [...defaultManifest.services, ...defaultManifest.session];
  ctx.assembly = ctx.includeBuiltins ? builtinIdsForProfile(ctx.assemblyProfile) : [];
  const toolNamesForPrompt = ctx.toolDefinitions.map((tool) => tool.name);
  ctx.resolveSystemPrompt = (): string => {
    if (typeof options.systemPrompt === "function") return options.systemPrompt();
    if (typeof options.systemPrompt === "string" && options.systemPrompt.length > 0) return options.systemPrompt;
    const lines = [
      "You are zeta, an interactive coding agent running in the user's terminal.",
      "",
      "Environment:",
      `- Current working directory: ${process.cwd()}`,
      `- Platform: ${process.platform}`,
      `- Date: ${new Date().toISOString().slice(0, 10)}`,
      toolNamesForPrompt.length > 0 ? `- Available tools: ${toolNamesForPrompt.join(", ")}` : "",
      "",
      "Guidelines:",
      "- Use the provided tools whenever the answer depends on files, directories, commands, or other system state.",
      "- Do not invent file contents, paths, or command output; inspect them with tools first.",
      "- File tool paths must be absolute and inside the current working directory.",
      "- Answer environment questions (cwd, platform, git status, etc.) from the Environment section or by calling tools.",
      "- Reply in the same language the user uses. Keep answers concise and concrete.",
    ].filter((line) => line.length > 0);
    const scopeSections = ctx.dispatchScope.getStore()?.sections;
    const sections = scopeSections ?? ctx.sectionRegistry.snapshot().map((slot) => slot.value.text);
    if (sections.length > 0) lines.push("", "Plugin sections:", ...sections);
    return lines.join("\n");
  };
}
