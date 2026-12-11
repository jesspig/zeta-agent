import {
  createCapabilityReport,
  isCapabilityState,
  type CapabilityReport,
  type CapabilityReportMap,
} from "@zeta-agent/capabilities/probe";
import {
  CRITICAL_LAYERS,
  operationState,
  type Capabilities,
  type CapabilityKey,
  type OperationCapabilityReport,
  type OperationName,
} from "@zeta-agent/security";
import type { AssemblyProfile } from "./builtins";
import type { CapabilityDiagnostic, CapabilityState } from "./manifest";

const TOOL_OPERATION: Readonly<Record<string, OperationName>> = Object.freeze({
  read: "file.read",
  ls: "file.list",
  grep: "file.read",
  find: "file.list",
  write: "file.write",
  edit: "file.applyPatch",
  bash: "shell.start",
  powershell: "shell.start",
});

export function operationForTool(name: string): OperationName | undefined {
  return TOOL_OPERATION[name];
}

export function reportsFromBackend(
  capabilities: Capabilities,
  operations: OperationCapabilityReport,
  options: { readonly profile?: AssemblyProfile; readonly now?: () => number } = {}
): CapabilityReportMap {
  const observedAt = options.now?.() ?? Date.now();
  const reports: Record<string, CapabilityReport> = {};

  for (const layer of CRITICAL_LAYERS) {
    const state = capabilities[layer as CapabilityKey] as CapabilityState;
    reports[`capability:${layer}`] = createCapabilityReport(
      state,
      `capability.${layer} 的后端探测结果：${state}`,
      [{ source: "security.capabilities", detail: `${layer}=${state}`, ok: state === "active" }],
      observedAt
    );
  }
  for (const operation of Object.keys(operations.operations) as OperationName[]) {
    const state = operationState(operations, operation) as CapabilityState;
    reports[`operation:${operation}`] = createCapabilityReport(
      state,
      `operation.${operation} 的后端探测结果：${state}`,
      [{ source: "security.operations", detail: `${operation}=${state}`, ok: state === "active" }],
      observedAt
    );
  }
  for (const [tool, operation] of Object.entries(TOOL_OPERATION)) {
    const state = operationState(operations, operation) as CapabilityState;
    reports[`tool:${tool}`] = createCapabilityReport(
      state,
      `tool.${tool} 走 operation.${operation}，探测结果：${state}`,
      [{ source: "security.operations", detail: `${tool}->${operation}=${state}`, ok: state === "active" }],
      observedAt
    );
  }

  if (options.profile !== undefined) {
    const observed = [
      ...CRITICAL_LAYERS.map((layer) => capabilities[layer as CapabilityKey] as CapabilityState),
      ...Object.values(operations.operations) as CapabilityState[],
    ];
    const sawActive = observed.some((state) => state === "active");
    const failed = observed.some((state) => state === "degraded" || state === "unsupported" || state === "disabled");
    const state: CapabilityState = failed
      ? sawActive ? "partial" : "degraded"
      : sawActive ? "partial" : "pending";
    reports[`profile:${options.profile}`] = createCapabilityReport(
      state,
      `profile ${options.profile} 从 ${observed.length} 条真实观察折叠为 ${state}，声明档位不单独定状态`,
      [{ source: "backend-fold", detail: `observations=${observed.length} observed-active=${observed.filter((item) => item === "active").length}`, ok: sawActive }],
      observedAt
    );
  }
  return reports;
}

export function foldCapabilityReports(
  profile: AssemblyProfile,
  reports: CapabilityReportMap
): CapabilityDiagnostic[] {
  const diagnostics: CapabilityDiagnostic[] = [];
  for (const [id, report] of Object.entries(reports)) {
    if (report === undefined || !isCapabilityState(report.state)) continue;
    diagnostics.push({
      id,
      state: report.state,
      reason: report.reason,
      evidence: report.evidence,
    });
  }
  const profileId = `profile:${profile}`;
  if (!diagnostics.some((item) => item.id === profileId)) {
    diagnostics.unshift({
      id: profileId,
      state: "pending",
      reason: "profile 声明未经能力报告探测，失败关闭",
      evidence: [{ source: "policy", detail: "declaration-only", ok: false }],
    });
  }
  return diagnostics;
}

export function diagnoseCapabilities(
  profile: AssemblyProfile,
  reportsOrCapabilities: CapabilityReportMap | Capabilities,
  operations?: OperationCapabilityReport
): CapabilityDiagnostic[] {
  const reports: CapabilityReportMap = operations === undefined
    ? reportsOrCapabilities as CapabilityReportMap
    : reportsFromBackend(reportsOrCapabilities as Capabilities, operations);
  return foldCapabilityReports(profile, reports);
}

export function executableToolNames(
  toolNames: readonly string[],
  diagnostics: readonly CapabilityDiagnostic[]
): readonly string[] {
  const states = new Map(
    diagnostics
      .filter((item) => item.id.startsWith("tool:"))
      .map((item) => [item.id.slice("tool:".length), item.state])
  );
  return toolNames.filter((name) => {
    const state = states.get(name);
    return state === undefined || state === "active";
  });
}
