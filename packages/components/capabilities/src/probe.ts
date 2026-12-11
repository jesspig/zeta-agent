export const CAPABILITY_STATES = Object.freeze([
  "active",
  "partial",
  "degraded",
  "disabled",
  "unsupported",
  "pending",
] as const);

export type CapabilityState = (typeof CAPABILITY_STATES)[number];

export interface CapabilityEvidence {
  readonly source: string;
  readonly detail: string;
  readonly ok: boolean;
}

export interface CapabilityReport {
  readonly state: CapabilityState;
  readonly reason: string;
  readonly evidence: readonly CapabilityEvidence[];
  readonly observedAt: number;
}

export type CapabilityReportMap = Readonly<Record<string, CapabilityReport>>;

export interface CapabilityProber {
  probeCapability(capability: string): CapabilityReport;
  probeAll(): CapabilityReportMap;
}

export const CAPABILITY_PROBE_IDS = Object.freeze({
  exec: "runtime.exec",
  childProcess: "runtime.childProcess",
  tempFile: "runtime.tempFile",
  fixture: "runtime.fixture",
  sandbox: "sandbox",
} as const);

export function isCapabilityState(value: unknown): value is CapabilityState {
  return typeof value === "string" && (CAPABILITY_STATES as readonly string[]).includes(value);
}

export function createCapabilityReport(
  state: CapabilityState,
  reason: string,
  evidence: readonly CapabilityEvidence[],
  observedAt: number
): CapabilityReport {
  if (!isCapabilityState(state)) throw new Error(`INVALID_CAPABILITY_STATE: ${state}`);
  if (reason.length === 0) throw new Error("CAPABILITY_REASON_REQUIRED");
  if (evidence.length === 0) throw new Error("CAPABILITY_EVIDENCE_REQUIRED");
  return Object.freeze({
    state,
    reason,
    evidence: Object.freeze(evidence.map((item) => Object.freeze({ ...item }))),
    observedAt,
  });
}
