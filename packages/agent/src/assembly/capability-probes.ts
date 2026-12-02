import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY_PROBE_IDS,
  CAPABILITY_STATES,
  createCapabilityReport,
  type CapabilityEvidence,
  type CapabilityProber,
  type CapabilityReport,
  type CapabilityReportMap,
} from "@zeta-agent/capabilities/probe";
import type { Capabilities, OperationCapabilityReport } from "@zeta-agent/security";
import type { AssemblyProfile } from "./builtins";
import type { CapabilityState } from "./manifest";
import { reportsFromBackend } from "./profile";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHILD = join(here, "__fixtures__", "capability-child.mjs");
const DEFAULT_FIXTURE = join(here, "__fixtures__", "capability-fixture.json");
const CHILD_TOKEN = "zeta-child-probe";
const TEMP_TOKEN = "zeta-temp-probe";
const FIXTURE_KIND = "capability-probe-fixture";

interface CapabilityProbeHooks {
  readonly now?: () => number;
  readonly runInProcess?: () => string;
  readonly spawnFixture?: (script: string, cwd: string, confined: boolean) => { readonly status: number | null; readonly stdout: string };
  readonly withTempFile?: (visit: (path: string) => void) => void;
  readonly readFixture?: (path: string) => string;
}

interface CapabilityProbeOptions extends CapabilityProbeHooks {
  readonly childScript?: string;
  readonly fixturePath?: string;
  readonly tempRoot?: string;
  /** 提供后端观察时，probeAll 同时折叠 layer/operation/tool/profile 报告。 */
  readonly profile?: AssemblyProfile;
  readonly capabilities?: Capabilities;
  readonly operations?: OperationCapabilityReport;
}

interface ChildObservation {
  readonly token?: unknown;
  readonly cwd?: unknown;
  readonly confined?: unknown;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * active 只能来自真实执行路径的肯定证据；声明、策略、命题式自证都不算。
 * 任何声称 active 却没有对应证据的报告都直接抛错，不让工具悄悄获得权限。
 */
export function assertActiveHasCodePath(report: CapabilityReport, id: string): void {
  if (report.state !== "active") return;
  const fromRealPath = report.evidence.some((item) =>
    item.ok && /^(in-process|child-process|temp-file|local-fixture|security\.(capabilities|operations))$/.test(item.source)
  );
  if (!fromRealPath) {
    throw new Error(`CAPABILITY_ACTIVE_WITHOUT_CODE_PATH: ${id}`);
  }
}

function childEnv(confined: boolean): Readonly<Record<string, string>> {
  return {
    PATH: process.env.PATH ?? "",
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "" } : {}),
    ZETA_CAPABILITY_TOKEN: CHILD_TOKEN,
    ...(confined ? { ZETA_CAPABILITY_CONFINED: "1" } : {}),
  };
}

function defaultSpawn(script: string, cwd: string, confined: boolean) {
  const result = spawnSync(process.execPath, [script], {
    cwd,
    encoding: "utf8",
    timeout: 5000,
    env: { ...childEnv(confined) },
  });
  return { status: result.status, stdout: result.stdout ?? "" };
}

function defaultWithTempFile(root: string | undefined, visit: (path: string) => void): void {
  const dir = mkdtempSync(join(root ?? tmpdir(), "zeta-cap-"));
  try {
    visit(join(dir, "probe.txt"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function failure(id: string, state: "degraded" | "unsupported", source: string, error: unknown, now: () => number): CapabilityReport {
  const detail = message(error);
  return createCapabilityReport(state, id + " 探测失败关闭：" + detail, [{ source, detail, ok: false }], now());
}

function probeExec(now: () => number, run: () => string): CapabilityReport {
  const id = CAPABILITY_PROBE_IDS.exec;
  try {
    const observed = run();
    const expected = createHash("sha256").update("zeta-exec:" + process.pid).digest("hex");
    const ok = observed === expected;
    const evidence: CapabilityEvidence = { source: "in-process", detail: "sha256-verified:" + digest("zeta-exec"), ok };
    return createCapabilityReport(ok ? "active" : "degraded", ok ? "真实进程内执行已完成并校验摘要" : "进程内执行结果不符合预期", [evidence], now());
  } catch (error) {
    return failure(id, "degraded", "in-process", error, now);
  }
}

function probeChild(now: () => number, spawn: NonNullable<CapabilityProbeHooks["spawnFixture"]>, script: string, cwd: string): CapabilityReport {
  const id = CAPABILITY_PROBE_IDS.childProcess;
  try {
    const child = spawn(script, cwd, false);
    const parsed = JSON.parse(child.stdout) as ChildObservation;
    const ok = child.status === 0 && parsed.token === CHILD_TOKEN;
    const evidence: CapabilityEvidence = { source: "child-process", detail: "exit=" + child.status + " token-verified", ok };
    return createCapabilityReport(ok ? "active" : "degraded", ok ? "真实子进程按静态 fixture 执行并回传标记" : "子进程退出码或标记不匹配", [evidence], now());
  } catch (error) {
    return failure(id, "degraded", "child-process", error, now);
  }
}

function probeTempFile(now: () => number, withTempFile: NonNullable<CapabilityProbeHooks["withTempFile"]>): CapabilityReport {
  const id = CAPABILITY_PROBE_IDS.tempFile;
  try {
    let verified = false;
    let detail = "临时文件未回读";
    withTempFile((path) => {
      writeFileSync(path, TEMP_TOKEN, "utf8");
      const content = readFileSync(path, "utf8");
      verified = content === TEMP_TOKEN;
      detail = "write-read-match digest=" + digest(content);
    });
    return createCapabilityReport(verified ? "active" : "degraded", verified ? "临时文件真实写入并回读一致" : "临时文件回读内容不一致", [{ source: "temp-file", detail, ok: verified }], now());
  } catch (error) {
    return failure(id, "degraded", "temp-file", error, now);
  }
}

function probeFixture(now: () => number, read: NonNullable<CapabilityProbeHooks["readFixture"]>, path: string): CapabilityReport {
  const id = CAPABILITY_PROBE_IDS.fixture;
  try {
    const parsed = JSON.parse(read(path)) as { readonly kind?: unknown; readonly token?: unknown };
    const ok = parsed.kind === FIXTURE_KIND && typeof parsed.token === "string" && parsed.token.length > 0;
    const evidence: CapabilityEvidence = { source: "local-fixture", detail: "fixture-kind-verified:" + digest(String(parsed.kind)), ok };
    return createCapabilityReport(ok ? "active" : "unsupported", ok ? "本地 fixture 内容校验通过" : "本地 fixture 内容不符合契约", [evidence], now());
  } catch (error) {
    return failure(id, "unsupported", "local-fixture", error, now);
  }
}

/** 系统级沙箱无证据一律 unsupported；本地子进程目录约束不构成沙箱证据。 */
function probeSandbox(now: () => number, spawn: NonNullable<CapabilityProbeHooks["spawnFixture"]>, script: string, tempRoot: string | undefined): CapabilityReport {
  const id = CAPABILITY_PROBE_IDS.sandbox;
  try {
    const dir = mkdtempSync(join(tempRoot ?? tmpdir(), "zeta-sandbox-"));
    try {
      const child = spawn(script, dir, true);
      const parsed = JSON.parse(child.stdout) as ChildObservation;
      const confined = child.status === 0 && parsed.confined === true && parsed.cwd === dir;
      const evidence: CapabilityEvidence = {
        source: "child-process",
        detail: "confined=" + confined + " cwd-match",
        ok: confined,
      };
      return createCapabilityReport("unsupported", confined ? "仅观察到本地子进程目录约束，无系统级沙箱证据" : "子进程目录约束观察失败，无系统级沙箱证据", [evidence], now());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    return failure(id, "unsupported", "child-process", error, now);
  }
}

/** 只用真实执行、真实子进程、临时文件与本地 fixture 探测；任何失败都带证据关闭。 */
export function createCapabilityProber(options: CapabilityProbeOptions = {}): CapabilityProber {
  const now = options.now ?? (() => Date.now());
  const runInProcess = options.runInProcess ?? (() => createHash("sha256").update("zeta-exec:" + process.pid).digest("hex"));
  const spawn = options.spawnFixture ?? defaultSpawn;
  const withTempFile = options.withTempFile ?? ((visit) => defaultWithTempFile(options.tempRoot, visit));
  const readFixture = options.readFixture ?? ((path) => readFileSync(path, "utf8"));
  const script = options.childScript ?? DEFAULT_CHILD;
  const fixturePath = options.fixturePath ?? DEFAULT_FIXTURE;
  const probes: Readonly<Record<string, () => CapabilityReport>> = Object.freeze({
    [CAPABILITY_PROBE_IDS.exec]: () => probeExec(now, runInProcess),
    [CAPABILITY_PROBE_IDS.childProcess]: () => probeChild(now, spawn, script, here),
    [CAPABILITY_PROBE_IDS.tempFile]: () => probeTempFile(now, withTempFile),
    [CAPABILITY_PROBE_IDS.fixture]: () => probeFixture(now, readFixture, fixturePath),
    [CAPABILITY_PROBE_IDS.sandbox]: () => probeSandbox(now, spawn, script, options.tempRoot),
  });

  const backendReports: CapabilityReportMap = options.capabilities !== undefined && options.operations !== undefined
    ? reportsFromBackend(options.capabilities, options.operations, { ...(options.profile === undefined ? {} : { profile: options.profile }), now })
    : {};

  return {
    probeCapability(capability) {
      const probe = probes[capability];
      const report = probe !== undefined
        ? probe()
        : backendReports[capability] ?? createCapabilityReport(
          "unsupported", capability + " 没有对应探针，失败关闭",
          [{ source: "probe-registry", detail: "unknown=" + capability, ok: false }], now()
        );
      assertActiveHasCodePath(report, capability);
      return report;
    },
    probeAll() {
      const reports: Record<string, CapabilityReport> = { ...backendReports };
      for (const [id, probe] of Object.entries(probes)) reports[id] = probe();
      for (const [id, report] of Object.entries(reports)) assertActiveHasCodePath(report, id);
      return Object.freeze(reports);
    },
  };
}

/** 插件 API 的 capabilities() 与 facade 可见性共用同一报告；partial/pending 收敛成 degraded。 */
export function projectCapabilities(reports: CapabilityReportMap, fallback: Capabilities): Capabilities {
  const project = (layer: keyof Capabilities): Capabilities[typeof layer] => {
    const report = reports["capability:" + layer];
    const observed = report?.state;
    const state: CapabilityState | undefined = observed !== undefined && (CAPABILITY_STATES as readonly string[]).includes(observed)
      ? observed
      : fallback[layer];
    if (report !== undefined) assertActiveHasCodePath(report, "capability:" + layer);
    if (state === "partial" || state === "pending") return "degraded";
    return state;
  };
  return {
    isolation: project("isolation"),
    seccomp: project("seccomp"),
    fsConfinement: project("fsConfinement"),
    auditSink: project("auditSink"),
    egressDefaultDeny: project("egressDefaultDeny"),
  };
}