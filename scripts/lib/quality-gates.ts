
type GateStatus = "pass" | "fail" | "skipped" | "unverified";
type GateCategory =
  | "structure"
  | "tests"
  | "performance"
  | "security"
  | "platform"
  | "supply-chain"
  | "authenticity"
  | "pty";
type GateScope = "local" | "cross-platform" | "network";

interface GateEvidence {
  readonly kind: "command" | "file" | "measurement" | "config";
  readonly ref: string;
}

export interface GateResult {
  readonly id: string;
  readonly category: GateCategory;
  readonly name: string;
  readonly status: GateStatus;
  readonly scope: GateScope;
  readonly detail: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
  readonly evidence: readonly GateEvidence[];
}

export interface QualityReport {
  readonly schema: number;
  readonly generatedAt: string;
  readonly environment: {
    readonly platform: string;
    readonly arch: string;
    readonly bun: string;
  };
  readonly gates: readonly GateResult[];
}

interface GateSummary {
  readonly total: number;
  readonly pass: number;
  readonly fail: number;
  readonly skipped: number;
  readonly unverified: number;
  readonly byCategory: Readonly<
    Record<GateCategory, { pass: number; fail: number; skipped: number; unverified: number }>
  >;
}

const CATEGORIES: readonly GateCategory[] = [
  "structure",
  "tests",
  "performance",
  "security",
  "platform",
  "supply-chain",
  "authenticity",
  "pty",
];

function emptyCounts(): { pass: number; fail: number; skipped: number; unverified: number } {
  return { pass: 0, fail: 0, skipped: 0, unverified: 0 };
}

export function summarizeReport(report: QualityReport): GateSummary {
  const byCategory = Object.fromEntries(CATEGORIES.map((name) => [name, emptyCounts()])) as Record<
    GateCategory,
    { pass: number; fail: number; skipped: number; unverified: number }
  >;
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let unverified = 0;
  for (const item of report.gates) {
    byCategory[item.category][item.status] += 1;
    if (item.status === "pass") pass += 1;
    else if (item.status === "fail") fail += 1;
    else if (item.status === "skipped") skipped += 1;
    else unverified += 1;
  }
  return { total: report.gates.length, pass, fail, skipped, unverified, byCategory };
}

export function assertReportAcceptable(report: QualityReport): void {
  for (const item of report.gates) {
    if (item.status === "fail") throw new Error(`GATE_FAILED: ${item.id}: ${item.detail}`);
    if (item.status !== "pass" && item.scope === "local") {
      throw new Error(`GATE_NOT_PASSED: ${item.id}: ${item.detail}`);
    }
    if (item.status !== "pass" && item.detail.trim() === "") {
      throw new Error(`GATE_REASON_MISSING: ${item.id}`);
    }
  }
}

export function renderMarkdown(report: QualityReport): string {
  const summary = summarizeReport(report);
  const lines = [
    "# 全量质量门报告",
    "",
    `- 生成时间：${report.generatedAt}`,
    `- 环境：${report.environment.platform}/${report.environment.arch} · bun ${report.environment.bun}`,
    `- 总计：${summary.total} 个门；pass ${summary.pass} / fail ${summary.fail} / skipped ${summary.skipped} / unverified ${summary.unverified}`,
    "",
    "| 类别 | 门 | 状态 | 范围 | 说明 |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const item of report.gates) {
    lines.push(
      `| ${item.category} | ${item.id} | ${item.status} | ${item.scope} | ${item.detail.replaceAll("|", "\\|").replaceAll("\n", " ")} |`
    );
  }
  lines.push("", "## 分类汇总", "");
  for (const category of CATEGORIES) {
    const value = summary.byCategory[category];
    lines.push(
      `- ${category}: pass ${value.pass} / fail ${value.fail} / skipped ${value.skipped} / unverified ${value.unverified}`
    );
  }
  lines.push("");
  return lines.join("\n");
}

export interface TestSource {
  readonly path: string;
  readonly content: string;
}

interface AuthenticityScan {
  readonly files: number;
  readonly publicApiImports: number;
  readonly realAsyncFiles: number;
  readonly parallelFiles: number;
  readonly faultInjectionFiles: number;
  readonly mockOnlyFiles: number;
  readonly fakeTimerFiles: number;
  readonly emptyAssertionFiles: number;
}

interface AuthenticityBaseline extends Omit<AuthenticityScan, "emptyAssertionFiles"> {
  readonly emptyAssertionFiles?: number;
  readonly fakeTimerFilesMax?: number;
}

const PUBLIC_API = /from\s+["'](?:@zeta-agent\/[\w-]+|(?:\.{1,2}\/)+(?:src\/)?index)["']/;
const REAL_ASYNC = /\bawait\s/;
const PARALLEL = /\b(?:Promise\.(?:all|allSettled)|Bun\.spawn|spawnSync|new Worker|worker_threads)\b/;
const FAULT_INJECTION =
  /\b(?:rmSync|unlinkSync|truncateSync|kill\s*\(|SIGKILL|SIGTERM|crash|corrupt)\b/i;
const MOCK = /\bmock\s*\(/;
const EXPECT = /\bexpect\s*\(/;
const FAKE_TIMER = /\b(?:setSystemTime|useFakeTimers)\s*\(/;
const EMPTY_ASSERTION =
  /\bexpect\s*\(\s*(?:"[^"]*"|'[^']*'|\d+(?:\.\d+)?|true|false|null|undefined)\s*\)\s*\.\s*toBe\s*\(\s*(?:"[^"]*"|'[^']*'|\d+(?:\.\d+)?|true|false|null|undefined)\s*\)/;
const SELF_ASSERTION =
  /\bexpect\s*\(\s*([A-Za-z_$][\w$.]*)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)/;

export function stripCommentsAndLiterals(source: string): string {
  let out = "";
  let mode: "code" | "line" | "block" | "single" | "double" | "template" = "code";
  const templateStack: string[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : "";
    if (mode === "code") {
      if (ch === "/" && next === "/") { mode = "line"; i += 2; out += " "; continue; }
      if (ch === "/" && next === "*") { mode = "block"; i += 2; out += " "; continue; }
      if (ch === "'") { mode = "single"; i += 1; out += " "; continue; }
      if (ch === '"') { mode = "double"; i += 1; out += " "; continue; }
      if (ch === "`") { mode = "template"; i += 1; out += " "; continue; }
      if (ch === "}" && templateStack[templateStack.length - 1] === "template") {
        templateStack.pop();
        mode = "template";
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (mode === "line") {
      if (ch === "\n") { mode = "code"; out += "\n"; }
      i += 1;
      continue;
    }
    if (mode === "block") {
      if (ch === "*" && next === "/") { mode = "code"; i += 2; } else { i += 1; }
      continue;
    }
    if (mode === "single" || mode === "double") {
      if (ch === "\\") { i += 2; continue; }
      if ((mode === "single" && ch === "'") || (mode === "double" && ch === '"')) {
        mode = "code";
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "`") { mode = "code"; i += 1; continue; }
    if (ch === "$" && next === "{") {
      templateStack.push("template");
      mode = "code";
      i += 2;
      out += " ";
      continue;
    }
    if (ch === "\\") { i += 2; continue; }
    i += 1;
  }
  return out;
}


export function scanAuthenticity(sources: readonly TestSource[]): AuthenticityScan {
  const result = {
    files: sources.length,
    publicApiImports: 0,
    realAsyncFiles: 0,
    parallelFiles: 0,
    faultInjectionFiles: 0,
    mockOnlyFiles: 0,
    fakeTimerFiles: 0,
    emptyAssertionFiles: 0,
  };
  for (const source of sources) {
    const content = source.content;
    if (PUBLIC_API.test(content)) result.publicApiImports += 1;
    if (REAL_ASYNC.test(content)) result.realAsyncFiles += 1;
    if (PARALLEL.test(content)) result.parallelFiles += 1;
    if (FAULT_INJECTION.test(content)) result.faultInjectionFiles += 1;
    if (MOCK.test(content) && !EXPECT.test(content)) result.mockOnlyFiles += 1;
    if (FAKE_TIMER.test(content)) result.fakeTimerFiles += 1;
    const stripped = stripCommentsAndLiterals(content);
    if (EMPTY_ASSERTION.test(stripped) || SELF_ASSERTION.test(stripped)) result.emptyAssertionFiles += 1;
  }
  return result;
}

export function assertAuthenticityBaseline(
  current: AuthenticityScan,
  baseline: AuthenticityBaseline
): void {
  for (const key of [
    "files",
    "publicApiImports",
    "realAsyncFiles",
    "parallelFiles",
    "faultInjectionFiles",
  ] as const) {
    if (current[key] < baseline[key]) {
      throw new Error(
        `AUTHENTICITY_BASELINE: ${key} ${current[key]} < ${baseline[key]}`
      );
    }
  }
  if (baseline.mockOnlyFiles !== 0 || current.mockOnlyFiles !== 0) {
    throw new Error(
      `MOCK_ONLY: 基线 ${baseline.mockOnlyFiles} / 当前 ${current.mockOnlyFiles} 个无断言的 mock-only 测试文件`
    );
  }
  if (baseline.emptyAssertionFiles !== undefined && (baseline.emptyAssertionFiles !== 0 || current.emptyAssertionFiles !== 0)) {
    throw new Error(
      `EMPTY_ASSERTION: 基线 ${baseline.emptyAssertionFiles} / 当前 ${current.emptyAssertionFiles} 个含字面量对字面量或变量自证空断言的测试文件`
    );
  }
  if (
    typeof baseline.fakeTimerFilesMax === "number" &&
    current.fakeTimerFiles > baseline.fakeTimerFilesMax
  ) {
    throw new Error(
      `FAKE_TIMER_RATCHET: fakeTimerFiles ${current.fakeTimerFiles} > max ${baseline.fakeTimerFilesMax}`
    );
  }
}

interface SbomComponent {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly kind: "library";
}

interface Sbom {
  readonly schema: "zeta-sbom-1";
  readonly generatedFrom: string;
  readonly lockfileVersion: number;
  readonly components: readonly SbomComponent[];
}

function parseLockfile(lockText: string): unknown {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < lockText.length; index += 1) {
    const char = lockText[index]!;
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === "/" && lockText[index + 1] === "/") {
      while (index < lockText.length && lockText[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }
    output += char;
  }
  return JSON.parse(output.replace(/,\s*([}\]])/g, "$1"));
}

export function parseSbomFromLockfile(lockText: string, source = "bun.lock"): Sbom {
  let parsed: unknown;
  try {
    parsed = parseLockfile(lockText);
  } catch (error) {
    throw new Error(`SBOM_PARSE: ${source}: ${(error as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null) throw new Error("SBOM_SHAPE: 非对象");
  const root = parsed as { lockfileVersion?: unknown; packages?: unknown };
  if (typeof root.lockfileVersion !== "number") throw new Error("SBOM_SHAPE: 缺 lockfileVersion");
  if (typeof root.packages !== "object" || root.packages === null) {
    throw new Error("SBOM_SHAPE: 缺 packages");
  }
  const components: SbomComponent[] = [];
  for (const [name, entry] of Object.entries(root.packages)) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") {
      throw new Error(`SBOM_SPEC_INVALID: ${name}`);
    }
    const spec = entry[0];
    if (spec.includes("@workspace:")) continue;
    if (entry.length < 4 || typeof entry[3] !== "string") {
      throw new Error(`SBOM_INTEGRITY_MISSING: ${name}`);
    }
    const at = spec.lastIndexOf("@");
    if (at <= 0) throw new Error(`SBOM_VERSION_INVALID: ${name}`);
    const componentName = spec.slice(0, at);
    const version = spec.slice(at + 1).split("(")[0]!;
    if (version === "") throw new Error(`SBOM_VERSION_INVALID: ${name}`);
    components.push({ name: componentName, version, integrity: entry[3], kind: "library" });
  }
  const unique = new Map(components.map((item) => [`${item.name}@${item.version}`, item]));
  const sorted = [...unique.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  );
  components.length = 0;
  components.push(...sorted);
  return {
    schema: "zeta-sbom-1",
    generatedFrom: source,
    lockfileVersion: root.lockfileVersion,
    components,
  };
}

interface ReleaseAgeInput {
  readonly name: string;
  readonly version: string;
  readonly publishedAt: string | null;
}

interface ReleaseAgeResult {
  readonly checked: number;
  readonly skipped: number;
  readonly tooNew: readonly string[];
  readonly minDays: number;
}

export function checkReleaseAges(
  inputs: readonly ReleaseAgeInput[],
  now: Date,
  minDays: number
): ReleaseAgeResult {
  if (!Number.isFinite(minDays) || minDays < 0) throw new Error("INVALID_RELEASE_AGE_WINDOW");
  const tooNew: string[] = [];
  let checked = 0;
  let skipped = 0;
  const threshold = now.getTime() - minDays * 24 * 60 * 60 * 1000;
  for (const input of inputs) {
    if (input.publishedAt === null) {
      skipped += 1;
      continue;
    }
    const published = Date.parse(input.publishedAt);
    if (!Number.isFinite(published)) {
      skipped += 1;
      continue;
    }
    checked += 1;
    if (published > threshold) tooNew.push(`${input.name}@${input.version}`);
  }
  return { checked, skipped, tooNew, minDays };
}

export interface PerfMetrics {
  readonly firstFrameMs: number;
  readonly effectMs: number;
  readonly reloadMs: number;
  readonly guardWaitMs: number;
  readonly longSessionMs: number;
  readonly memBytes: number;
  readonly tokenCost: number;
}

export interface PerfBudget {
  readonly maxFirstFrameMs: number;
  readonly maxEffectMs: number;
  readonly maxReloadMs: number;
  readonly maxGuardWaitMs: number;
  readonly maxLongSessionMs: number;
  readonly maxMemBytes: number;
  readonly maxTokenCost: number;
}

interface PerfCheck {
  readonly name: keyof PerfMetrics;
  readonly value: number;
  readonly limit: number;
  readonly ok: boolean;
}

export function evaluatePerf(metrics: PerfMetrics, budget: PerfBudget): readonly PerfCheck[] {
  const names = Object.keys(metrics) as (keyof PerfMetrics)[];
  for (const name of names) {
    if (!Number.isFinite(metrics[name]) || metrics[name] < 0) {
      throw new Error(`PERF_METRIC_INVALID: ${name}`);
    }
  }
  const limits: Record<keyof PerfMetrics, number> = {
    firstFrameMs: budget.maxFirstFrameMs,
    effectMs: budget.maxEffectMs,
    reloadMs: budget.maxReloadMs,
    guardWaitMs: budget.maxGuardWaitMs,
    longSessionMs: budget.maxLongSessionMs,
    memBytes: budget.maxMemBytes,
    tokenCost: budget.maxTokenCost,
  };
  for (const [name, limit] of Object.entries(limits)) {
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new Error(`PERF_BUDGET_INVALID: ${name}`);
    }
  }
  return names.map((name) => ({
    name,
    value: metrics[name],
    limit: limits[name],
    ok: metrics[name] <= limits[name],
  }));
}
