import { builtinToolDefinitions, type ToolDefinition, type ToolResourceLimits } from "../tools/builtins";
import { createAssemblyManifest } from "../assembly/manifest";
import { builtinIdsForProfile } from "../assembly/builtins";
import type { AgentContext } from "./context";
import type { AgentOptions } from "./types.agent";
import type { PermissionPolicy } from "../plugins/permissions/policy";
import { createEgressPolicy, type EgressPolicy, type EgressTarget, type ExecutionBackend, type StructuredExecutionBackend } from "@zeta-agent/security";

/** 默认装配清单来自真实 BUILTIN_PLUGINS 注册表，不再手写 skills/session/mode。 */
export const DEFAULT_ASSEMBLY: readonly string[] = builtinIdsForProfile("local-safe");

export function listAssembly(): readonly string[] {
  return [...DEFAULT_ASSEMBLY];
}

/**
 * 默认 withhold 的发射工具清单：这些工具会改变外部世界，批次内先 enqueue，commit 才派发。
 * 只读工具（read/ls/grep/find 等）不在清单内，保持即时执行。
 */
export const DEFAULT_EMISSION_TOOLS: readonly string[] = Object.freeze([
  "write",
  "edit",
  "bash",
  "powershell",
]);

/** 默认装配的发射类工具必须先确认；显式注入 policy 的调用方自己承担裁决。 */
export function defaultPermissionPolicy(emissionTools: readonly string[]): PermissionPolicy {
  return {
    kind: "rule",
    rule: { effect: "ASK", tool: [...emissionTools], reason: "EMISSION_CONFIRM_REQUIRED" },
  };
}

export function builtinTools(options: {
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

/** builtin 工具、静态贡献、服务清单与系统提示词装配；插件与服务仍走注册入口。 */
export function setupToolAssembly(ctx: AgentContext): void {
  const { options } = ctx;
  ctx.toolDefinitions = ctx.includeBuiltins
    ? builtinTools({
        securityBackend: ctx.securityBackend,
        allowedDirectories: ctx.allowedDirectories,
        structuredBackend: ctx.structuredBackend,
        toolLimits: options.toolLimits,
        // 默认拒绝的出站策略也必须随 ShellRequest 下发，避免 shell 绕开数据面。
        egressPolicy: options.egressPolicy ?? createEgressPolicy(),
        egressTarget: options.egressTarget,
        shellLimits: options.shellLimits,
      })
    : [];
  // 只有 builtin 工具走静态 contributions；插件与服务都经真实注册入口（安装事务 + registry）。
  ctx.contributions = ctx.includeBuiltins
    ? ctx.toolDefinitions.map((tool) => ({ kind: "tool", tool }))
    : [];
  // 服务清单由统一装配 manifest 注入；缺省时仍从注册表派生，保持 SDK/CLI 一致。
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
    // section 贡献是真实提示词的一部分，按注册入口的 order 排序后追加；在途 run 用捕获的旧快照。
    const scopeSections = ctx.dispatchScope.getStore()?.sections;
    const sections = scopeSections ?? ctx.sectionRegistry.snapshot().map((slot) => slot.value.text);
    if (sections.length > 0) lines.push("", "Plugin sections:", ...sections);
    return lines.join("\n");
  };
}
