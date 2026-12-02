import { safeInput } from "./isolated-protocol";
import { pluginSystemSandbox } from "./sandbox-support";
import type { AgentEvent } from "../runtime/agent";
import type { PluginContribution } from "./types";
import type {
  CapabilityRecord,
  InvokeResult,
  IsolationReport,
  SerializedContribution,
  SerializedMeta,
} from "./isolated-evaluator-types";

export type InvokePort = (handlerId: string, event?: unknown, signal?: AbortSignal) => Promise<InvokeResult>;

function metaOf(item: SerializedMeta) {
  return {
    ...(item.order === undefined ? {} : { order: item.order }),
    ...(item.priority === undefined ? {} : { priority: item.priority }),
    ...(item.dependsOn === undefined ? {} : { dependsOn: item.dependsOn }),
    ...(item.replaceable === undefined ? {} : { replaceable: item.replaceable }),
    ...(item.required === undefined ? {} : { required: item.required }),
    ...(item.source === undefined ? {} : { source: item.source }),
    ...(item.digest === undefined ? {} : { digest: item.digest }),
  };
}

export function makeReport(
  trusted: boolean,
  contributions: readonly SerializedContribution[],
  installRegistered: boolean,
  termination: "confirmed" | "unknown",
  reconciliationValue?: string
): IsolationReport {
  const capabilities: CapabilityRecord[] = [];
  for (const item of contributions) {
    const executable = item.kind !== "section" && item.kind !== "service";
    const allowed = trusted && executable;
    const descriptorHandlerId = item.kind === "tool" ? item.tool.handlerId : "handlerId" in item ? item.handlerId : undefined;
    capabilities.push({
      kind: item.kind,
      ...("name" in item ? { name: item.name } : {}),
      ...("event" in item ? { event: item.event } : {}),
      ...(descriptorHandlerId === undefined ? {} : { handlerId: descriptorHandlerId }),
      executionPath: allowed ? "child-vm-ipc" : "host-data",
      executableInHost: allowed,
      reason: allowed
        ? "TRUSTED_IPC_PROXY"
        : executable
          ? "UNTRUSTED_HOST_EXECUTION_BLOCKED"
          : "DATA_ONLY_CONTRIBUTION",
    });
  }
  if (installRegistered) {
    capabilities.push({
      kind: "install",
      executionPath: trusted ? "child-vm-ipc" : "host-data",
      executableInHost: trusted,
      reason: trusted ? "TRUSTED_IPC_PROXY" : "UNTRUSTED_HOST_EXECUTION_BLOCKED",
    });
  }
  return {
    topLevelExecution: "child-vm",
    digestVerified: true,
    termination,
    ...(reconciliationValue === undefined ? {} : { reconciliation: reconciliationValue }),
    capabilities,
    systemSandbox: pluginSystemSandbox(),
  };
}

/** 序列化的贡献只在宿主做数据翻译；可执行项被替换为受限 IPC 代理。 */
export function translateContribution(item: SerializedContribution, invoke: InvokePort): PluginContribution {
  const meta = metaOf(item);
  switch (item.kind) {
    case "section":
      return { kind: "section", text: item.text, ...meta } as PluginContribution;
    case "service":
      return {
        kind: "service",
        name: item.name,
        ...(item.value === undefined ? {} : { value: item.value }),
        ...meta,
      } as PluginContribution;
    case "tool":
      return {
        kind: "tool",
        ...meta,
        tool: {
          name: item.tool.name,
          ...(item.tool.description === undefined ? {} : { description: item.tool.description }),
          parameters: item.tool.parameters,
          execute: (input: unknown, signal?: AbortSignal) =>
            invoke(item.tool.handlerId, input, signal).then((result) => {
              if (!result.ok) throw new Error(result.error ?? "PLUGIN_TOOL_INVOKE_FAILED");
              return result.value;
            }),
        },
      } as PluginContribution;
    case "hook":
      return {
        kind: "hook",
        event: item.event,
        ...meta,
        handler: (event: AgentEvent) => {
          void invoke(item.handlerId, safeInput(event)).catch(() => undefined);
        },
      } as PluginContribution;
    case "wrap":
      return {
        kind: "wrap",
        name: item.name,
        ...meta,
        handler: (event: AgentEvent, signal?: AbortSignal) =>
          invoke(item.handlerId, safeInput(event), signal).then(() => undefined),
      } as PluginContribution;
    case "task":
      return {
        kind: "task",
        name: item.name,
        ...meta,
        handler: () => invoke(item.handlerId, undefined).then(() => undefined),
      } as PluginContribution;
  }
}

export function translateIsolatedContributions(plugin: {
  readonly contributions: readonly PluginContribution[];
}): readonly PluginContribution[] {
  return plugin.contributions;
}
