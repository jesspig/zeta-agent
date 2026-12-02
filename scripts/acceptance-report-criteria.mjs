/**
 * T-01 验收报告 v2（zeta-acceptance/2）。
 *
 * 报告只从本次运行的命令日志与退出码渲染：每项命令的原始输出落盘并记录 sha256，
 * Markdown 由同一份 JSON 生成，禁止合并历史报告或手工改判 pass。
 * 运行：bun scripts/acceptance-report.mjs [Axx ...] [--baseline=<sha>] [--ci-evidence=<path>] [--run-id=<id>]
 * 骨架：bun scripts/acceptance-report.mjs --skeleton（只出结构与判据清单，不执行命令）
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCiEvidence, unverifiedCiEvidence } from "./ci-evidence.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPORT_REL = "reports";
export const EVIDENCE_REL = "reports/evidence/acceptance";
export const BUN = process.execPath;
export const SCHEMA = "zeta-acceptance/2";
export const GENERATOR_VERSION = "2.1.0";
export const CRITERION_VERSION = "zeta-criteria/ac01-ac25/1";
export const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;

export const ITEMS = [
  { id: "AC-01", title: "验收/发布报告绑定 commit、runId、日志哈希，fail 非零退出", commands: [
    { args: ["test", "scripts/acceptance-report.spec.mjs", "scripts/ci-evidence.spec.mjs", "scripts/release-check.spec.mjs", "scripts/check-current-ci.spec.mjs"], expect: "0 fail" },
  ] },  { id: "AC-02", title: "RED 反例先失败，文档基线与研究映射无断链", commands: [
    { args: ["scripts/red-gates.mjs"], expect: "0 RED" },
    { args: ["scripts/check_docs_links.mjs"], expect: "0 断链" },
  ] },
  { id: "AC-03", title: "Fiber 父 update 旧子退役与有界状态机", commands: [
    { args: ["test", "packages/components/cordis/src", "packages/framework/src/context.lifecycle.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-04", title: "Context/coeffect/events/exports 契约一致", commands: [
  ] },
  { id: "AC-05", title: "loader/HMR 连通提交、registry.replace 与故障回退", commands: [
  ] },
  { id: "AC-06", title: "loop decision/natural/all-terminate 队列语义", commands: [
    { args: ["test", "packages/agent-framework/src/runtime"], expect: "0 fail" },
  ] },
  { id: "AC-07", title: "生产 hook 单一 manager 与 priority/order/no-throw", commands: [
    { args: ["test", "packages/agent-framework/src/plugins", "packages/agent/src/facade.tool-boundary.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-08", title: "模型工具与 runTool 同管线、schema 与 idle settle", commands: [
    { args: ["test", "packages/agent-framework/src/tools", "packages/agent/src/facade.pipeline.t08.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-09", title: "SessionStore 重开 transcript/system/tool 与 usage", commands: [
    { args: ["test", "packages/agent/src/facade.session-restore.t09.spec.ts", "packages/agent/src/session"], expect: "0 fail" },
  ] },
  { id: "AC-10", title: "HMR 真实插件更新与 shutdown 无悬挂", commands: [
    { args: ["test", "packages/agent/src/plugins", "packages/agent/src/extensions", "apps/zeta-cli/src/hot-reload.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-11", title: "每跳 egress/凭证重验与跨 origin 去凭证", commands: [
    { args: ["test", "packages/components/security/src/egress.dataplane.spec.ts", "packages/components/security/src/credentials.spec.ts", "packages/agent/src/providers"], expect: "0 fail" },
  ] },
  { id: "AC-12", title: "文件原子写、结构化 shell、超时取消底层执行", commands: [
    { args: ["test", "packages/agent/src/tools", "packages/components/security/src/backend.matrix.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-13", title: "不可信插件真实 VM/进程求值与逃逸测试", commands: [
    { args: ["test", "packages/agent-framework/src/plugins/isolated-evaluator.spec.ts", "packages/agent/src/facade.isolated-plugin.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-14", title: "journal 原子、receipt、unknown 对账与 audit ack", commands: [
    { args: ["test", "packages/agent/src/plugins/effects", "packages/components/security/src/audit.integrity.spec.ts", "packages/components/security/src/audit.socket.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-15", title: "双租户实例/事件/配额/effects 隔离与 origin 门禁", commands: [
    { args: ["test", "packages/agent/src/tenant"], expect: "0 fail" },
  ] },
  { id: "AC-16", title: "daemon TTL/503/非 loopback 明文拒绝", commands: [
    { args: ["test", "packages/deploy/src/daemon.spec.ts", "packages/deploy/src/remote.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-17", title: "JSONL/SQLite 重开续聊、fork 与三崩溃窗口", commands: [
    { args: ["test", "packages/agent/src/session", "packages/agent/src/facade.session-restore.t17.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-18", title: "recap 请求投影、峰值下降与 RPC 持久控制", commands: [
    { args: ["test", "packages/agent/src/facade.compaction.projection.spec.ts", "packages/agent/src/assembly/protocol.session-control.spec.ts", "packages/deploy/src/rpc.spec.ts"], expect: "0 fail" },
  ] },
  { id: "AC-19", title: "MCP schema、三 transport 与 OAuth/unsupported", commands: [
    { args: ["test", "packages/agent/src/plugins/mcp"], expect: "0 fail" },
  ] },
  { id: "AC-20", title: "六 profile 真实可运行与单文件断网内置资源", commands: [
    { args: ["test", "packages/agent/src/assembly/profile-conformance.spec.ts", "packages/agent/src/resources"], expect: "0 fail" },
    { args: ["scripts/build-local.ts"] },
    { args: ["scripts/smoke-local.ts"], expect: "PASS" },
  ] },
  { id: "AC-21", title: "晋升授权不可转移、24 不变量与失败重放拒绝", commands: [
  ] },
  { id: "AC-22", title: "证据库不可变、effect span/OTLP 与两轮研究闭环", commands: [
  ] },
  { id: "AC-23", title: "三平台真实 PTY 无 skip 与 CLI/RPC 全方法", platformSensitive: true, ciBound: true, commands: [
    { args: ["scripts/gate-pty.mjs"], expect: "PASS pty:host" },
    { args: ["test", "apps/zeta-cli/src", "packages/deploy/src/rpc.spec.ts"], expect: "0 fail" },
    { args: ["scripts/check-current-ci.mjs"], expect: "PASS current-ci" },
  ] },
  { id: "AC-24", title: "12 target 运行证据、embedded bytes 与升级回滚", platformSensitive: true, ciBound: true, commands: [
    { args: ["run", "build:local"] },
    { args: ["scripts/guard-architecture.mjs"], expect: "架构守护通过" },
    { args: ["scripts/target-evidence.mjs"], expect: "PASS" },
    { args: ["scripts/smoke-local.ts"], expect: "PASS rollback" },
    { args: ["scripts/check-current-ci.mjs"], expect: "PASS current-ci" },
  ] },
  { id: "AC-25", title: "全量 check/gates/acceptance v2 与 RC 绑定最终 commit", commands: [
    { args: ["run", "check"], expect: "PASS 核心语义零回归" },
    { args: ["scripts/release-check.mjs"], expect: "fail=0" },
  ], note: "acceptance v2 整体退出码由本报告证明；RC 必须绑定本次 baseline commit" },
];

export const ACCEPTANCE_SCHEMA = SCHEMA;
export const ITEM_IDS = ITEMS.map((item) => item.id);
export const ACCEPTANCE_MAP_PATH = ".handoff/evidence/T-10/acceptance-map.json";
const SPEC_ACC_PATH = ".handoff/spec/03-acceptance.md";

/**
 * AC→用例映射校验（T-10）：49 条唯一；mapped 条目的仓库内测试锚点必须可读。
 * 本地锚点是规划宿主产物，缺席记 warning 不算失败；
 * 仓库内锚点缺席即失败（fail-closed）。
 */
export function validateAcceptanceMap(root = ROOT, readBytes = (p) => readFileSync(p), anchorRoot = root) {
  const mapPath = resolve(root, ACCEPTANCE_MAP_PATH);
  if (!existsSync(mapPath)) throw new Error(`ACCEPTANCE_MAP_MISSING: ${ACCEPTANCE_MAP_PATH}`);
  const map = JSON.parse(readBytes(mapPath));
  if (map?.schema !== 1 || map?.specAcCount !== 49 || !Array.isArray(map.entries) || map.entries.length !== 49) {
    throw new Error("ACCEPTANCE_MAP_INVALID");
  }
  const failures = [];
  const warnings = [];
  const seen = new Set();
  for (const entry of map.entries) {
    if (typeof entry.ac !== "string" || !/^AC-\d{2}$/.test(entry.ac)) failures.push(`ACCEPTANCE_MAP_BAD_ID:${entry.ac}`);
    if (seen.has(entry.ac)) failures.push(`ACCEPTANCE_MAP_DUPLICATE:${entry.ac}`);
    seen.add(entry.ac);
    if (entry.status !== "mapped" && entry.status !== "pending") failures.push(`ACCEPTANCE_MAP_BAD_STATUS:${entry.ac}`);
    if (entry.status !== "mapped") continue;
    for (const test of entry.tests ?? []) {
      if (!test.file) { failures.push(`ACCEPTANCE_MAP_TEST_MISSING:${entry.ac}`); continue; }
      if (test.file.startsWith(".handoff/")) {
        if (!existsSync(resolve(anchorRoot, test.file))) warnings.push(`ACCEPTANCE_MAP_LOCAL_ARTIFACT_ABSENT:${entry.ac}:${test.file}`);
        continue;
      }
      if (!existsSync(resolve(anchorRoot, test.file))) failures.push(`ACCEPTANCE_MAP_FILE_MISSING:${entry.ac}:${test.file}`);
    }
  }
  let specAnchorChecked = false;
  try {
    const spec = String(readBytes(resolve(root, SPEC_ACC_PATH))).split(/\r?\n/);
    for (const entry of map.entries) {
      const lineNo = Number(entry.specAnchor?.split(":")[1]);
      if (!Number.isInteger(lineNo) || !spec[lineNo - 1]?.includes(`| ${entry.ac} |`)) {
        warnings.push(`ACCEPTANCE_MAP_SPEC_ANCHOR_UNVERIFIED:${entry.ac}`);
      }
    }
    specAnchorChecked = true;
  } catch {
    warnings.push(`ACCEPTANCE_MAP_SPEC_FILE_ABSENT:${SPEC_ACC_PATH}`);
  }
  if (failures.length > 0) throw new Error(`ACCEPTANCE_MAP_VALIDATION_FAILED: ${failures.join("; ")}`);
  return Object.freeze({ path: ACCEPTANCE_MAP_PATH, entries: map.entries.length, specAcCount: 49, specAnchorChecked, failures, warnings });
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sanitize(text) {
  const posixRoot = ROOT.replace(/\\/g, "/");
  return text
    .split(BUN).join("bun")
    .split(`file:///${posixRoot}/`).join("./")
    .split(`${posixRoot}/`).join("./")
    .split(ROOT).join(".")
    .replace(/[A-Za-z]:\\(?:[^\\]+\\)*zeta-agent\\/g, "./")
    .replace(/[A-Za-z]:\/(?:[^\/]+\/)*zeta-agent\//g, "./");
}

export function buildSummaryFromLogs(output) {
  const lines = output.split("\n");
  while (lines.length > 0 && lines[lines.length - 1].trim().length === 0) lines.pop();
  const matched = (line) => line.length > 0 && /pass|fail|PASS|FAIL|SKIPPED|UNVERIFIED|successful|exit=|SHA-256|装配|断链|没有|无未实现/i.test(line);
  const picked = [];
  for (let index = lines.length - 1; index >= 0 && picked.length < 6; index -= 1) {
    const line = lines[index].trim();
    if (!matched(line)) break;
    picked.unshift(line);
  }
  return picked.join("\n") || "无匹配摘要行（见日志）";
}

export function parseArgs(argv = []) {
  const ids = [];
  let baseline;
  let ciEvidence;
  let runId;
  let acceptedRisks;
  let expectedDigests;
  let skeleton = false;
  for (const arg of argv) {
    if (arg.startsWith("--baseline=")) baseline = arg.slice("--baseline=".length);
    else if (arg.startsWith("--ci-evidence=")) ciEvidence = arg.slice("--ci-evidence=".length);
    else if (arg.startsWith("--run-id=")) runId = arg.slice("--run-id=".length);
    else if (arg.startsWith("--accepted-risks=")) acceptedRisks = arg.slice("--accepted-risks=".length);
    else if (arg.startsWith("--expected-digests=")) expectedDigests = arg.slice("--expected-digests=".length);
    else if (arg === "--skeleton") skeleton = true;
    else if (arg.startsWith("--")) throw new Error(`UNKNOWN_OPTION: ${arg}`);
    else ids.push(arg);
  }
  const unknown = ids.filter((id) => !ITEM_IDS.includes(id));
  if (unknown.length > 0) throw new Error(`UNKNOWN_ITEM_ID: ${unknown.join(", ")}`);
  return { ids, baseline, ciEvidence, runId, acceptedRisks, expectedDigests, skeleton };
}

export function defaultRunGit(root = ROOT) {
  return (args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", shell: false });
    if (result.error !== undefined || result.status !== 0) {
      throw new Error(`GIT_FAILED: ${args.join(" ")} (${result.error?.message ?? result.stderr?.trim() ?? result.status})`);
    }
    return result.stdout;
  };
}
