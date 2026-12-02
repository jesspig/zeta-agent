/** 能力状态六态词表：声明不是状态，只有观察到的事实才能进入 active。 */
export const CAPABILITY_STATES = Object.freeze([
  "active",
  "partial",
  "degraded",
  "disabled",
  "unsupported",
  "pending",
] as const);

export type CapabilityState = (typeof CAPABILITY_STATES)[number];

/** 一次观察的原始事实；所有报告必须携带至少一条，失败同样留证。 */
export interface CapabilityEvidence {
  readonly source: string;
  readonly detail: string;
  readonly ok: boolean;
}

/** 能力探测报告：状态、理由、证据与观察时刻必须由同一次探测产生。 */
export interface CapabilityReport {
  readonly state: CapabilityState;
  readonly reason: string;
  readonly evidence: readonly CapabilityEvidence[];
  readonly observedAt: number;
}

/** 按能力 id 索引的报告集合；注入方与消费方共用同一份，不重复探测。 */
export type CapabilityReportMap = Readonly<Record<string, CapabilityReport>>;

export interface CapabilityProber {
  probeCapability(capability: string): CapabilityReport;
  probeAll(): CapabilityReportMap;
}

/** 探针 id 与生命周期探针（readiness/liveness/configDigest）分属不同命名空间。 */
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

/** 构造报告的唯一入口：无证据、空理由、非词表状态一律失败关闭。 */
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
