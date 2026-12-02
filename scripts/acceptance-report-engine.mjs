import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ACCEPTANCE_MAP_PATH,
  BUN,
  CRITERION_VERSION,
  DEFAULT_TIMEOUT_MS,
  EVIDENCE_REL,
  GENERATOR_VERSION,
  ITEM_IDS,
  ITEMS,
  ROOT,
  SCHEMA,
  buildSummaryFromLogs,
  defaultRunGit,
  parseArgs,
  sanitize,
  sha256Hex,
} from "./acceptance-report-criteria.mjs";
import { verifyCiEvidence, unverifiedCiEvidence } from "./ci-evidence.mjs";

export {
  ACCEPTANCE_MAP_PATH, ACCEPTANCE_SCHEMA, CRITERION_VERSION, GENERATOR_VERSION,
  ITEM_IDS, ITEMS, ROOT, REPORT_REL, SCHEMA, buildSummaryFromLogs, defaultRunGit,
  parseArgs, sha256Hex, validateAcceptanceMap,
} from "./acceptance-report-criteria.mjs";

export function collectRunContext(options = {}) {
  const {
    root = ROOT,
    baselineArg,
    runIdArg,
    runGit = defaultRunGit(root),
    now = () => new Date(),
    readBytes = (path) => readFileSync(path),
  } = options;
  const commit = (baselineArg ?? runGit(["rev-parse", "HEAD"])).trim();
  if (commit.length === 0) throw new Error("BASELINE_COMMIT_UNAVAILABLE");
  const ref = runGit(["rev-parse", "--abbrev-ref", "HEAD"]).trim() || "unknown";
  const sourceTreeHash = runGit(["rev-parse", `${commit}^{tree}`]).trim();
  if (sourceTreeHash.length === 0) throw new Error("SOURCE_TREE_HASH_UNAVAILABLE");
  const status = runGit(["status", "--porcelain"]).trim();
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const generatorSourceHash = sha256Hex(readBytes(join(root, "scripts/acceptance-report.mjs")));
  const timestamp = now().toISOString().replace(/[:.]/g, "-");
  return {
    id: runIdArg || `zeta-acceptance-${timestamp}-${commit.slice(0, 8)}`,
    baseline: {
      ref,
      commit,
      sourceTreeHash,
      worktreeClean: status.length === 0,
    },
    toolchain: {
      bun: process.versions.bun ?? null,
      node: process.versions.node,
      packageManager: packageJson.packageManager ?? "unknown",
    },
    generator: { version: GENERATOR_VERSION, sourceHash: generatorSourceHash },
    criterionVersion: CRITERION_VERSION,
    generatedAt: now().toISOString(),
  };
}

export function executeCommand(spec, context = {}) {
  const {
    root = ROOT,
    bun = BUN,
    runId,
    itemId,
    index = 0,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    spawn = spawnSync,
    writeBytes = (path, bytes) => writeFileSync(path, bytes),
  } = context;
  const result = spawn(bun, spec.args, {
    cwd: root,
    encoding: "utf8",
    shell: false,
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const exitLine = `exit=${result.status ?? "null"}${result.signal ? ` signal=${result.signal}` : ""}${result.error ? ` error=${result.error.code ?? "unknown"}` : ""}\n`;
  const rendered = sanitize(`${stdout}${stderr}${exitLine}`);
  const logPath = `${EVIDENCE_REL}/${runId}/${itemId}.${index}.log`;
  const bytes = Buffer.from(rendered, "utf8");
  mkdirSync(dirname(join(root, logPath)), { recursive: true });
  writeBytes(join(root, logPath), bytes);
  const timedOut = result.error?.code === "ETIMEDOUT" || result.timedOut === true;
  return {
    argv: ["bun", ...spec.args],
    cwd: ".",
    exitCode: result.status ?? null,
    signal: result.signal ?? null,
    timedOut,
    spawnError: result.error?.message ?? null,
    log: { path: logPath, sha256: sha256Hex(bytes), bytes: bytes.length },
    output: rendered,
    expected: spec.expect === undefined ? true : new RegExp(spec.expect).test(rendered),
  };
}

export function defaultPlatformSkip(root = ROOT) {
  const path = join(root, "reports/gates-platform.json");
  if (!existsSync(path)) return ["gates-platform.json 缺失"];
  const gates = JSON.parse(readFileSync(path, "utf8"));
  const skipped = gates
    .filter((gate) => gate.id?.startsWith("platform:") && gate.status !== "pass")
    .map((gate) => gate.id?.replace("platform:", "") ?? "unknown");
  return skipped;
}

export function evaluateItem(item, commandResults, options = {}) {
  const reasonCodes = [];
  let status = "pass";
  let note = item.note;
  for (const command of commandResults) {
    let commandStatus = "pass";
    if (command.spawnError !== null && command.spawnError !== undefined) {
      commandStatus = "blocked";
      reasonCodes.push(`COMMAND_SPAWN_ERROR:${command.spawnError}`);
    } else if (command.timedOut) {
      commandStatus = "fail";
      reasonCodes.push(`COMMAND_TIMED_OUT:${command.argv.join(" ")}`);
    } else if (command.signal !== null && command.signal !== undefined) {
      commandStatus = "fail";
      reasonCodes.push(`COMMAND_SIGNAL:${command.signal}`);
    } else if (command.exitCode !== 0) {
      commandStatus = "fail";
      reasonCodes.push(`COMMAND_NONZERO_EXIT:${command.argv.join(" ")}=${command.exitCode}`);
    } else if (!command.expected) {
      commandStatus = "fail";
      reasonCodes.push(`EXPECTED_MARKER_MISSING:${command.argv.join(" ")}`);
    }
    if (commandStatus === "fail") status = "fail";
    else if (commandStatus === "blocked" && status !== "fail") status = "blocked";
  }
  // 平台跳过门（T-06）：声明 platformSensitive 的条目（AC-23/AC-24）在平台 target 被跳过时必须 fail，
  // skipped 不得逃逸为 pass；非平台条目不经过本门。
  if (item.platformSensitive === true) {
    const skipped = options.platformSkipped ?? defaultPlatformSkip(options.root ?? ROOT);
    if (skipped.length > 0) {
      status = "fail";
      reasonCodes.push(`PLATFORM_TARGETS_SKIPPED:${skipped.join(",")}`);
      note = `${item.note ?? ""}；证据：${skipped.join(", ")}`;
    }
  }
  const logs = commandResults.map((command) => command.output).join("\n");
  return {
    id: item.id,
    title: item.title,
    criterionVersion: options.criterionVersion ?? CRITERION_VERSION,
    status,
    commands: commandResults.map((command) => ({
      argv: command.argv,
      cwd: command.cwd,
      exitCode: command.exitCode,
      signal: command.signal,
      timedOut: command.timedOut,
      log: command.log,
    })),
    evidence: commandResults.map((command) => command.log.path),
    summary: buildSummaryFromLogs(logs),
    reasonCodes,
    note,
  };
}

export async function runAcceptance(ids = [], options = {}) {
  const {
    root = ROOT,
    runId,
    criterionVersion = CRITERION_VERSION,
    execute = executeCommand,
    platformSkipped = defaultPlatformSkip(root),
  } = options;
  mkdirSync(join(root, EVIDENCE_REL), { recursive: true });
  const selected = ids.length === 0 ? ITEMS : ITEMS.filter((item) => ids.includes(item.id));
  if (selected.length === 0) throw new Error(`NO_ITEMS_SELECTED: ${ids.join(", ")}`);
  const results = [];
  for (const item of selected) {
    const commandResults = [];
    for (let index = 0; index < item.commands.length; index += 1) {
      commandResults.push(execute(item.commands[index], { root, runId, itemId: item.id, index }));
    }
    results.push(evaluateItem(item, commandResults, { criterionVersion, platformSkipped, root }));
    console.log(`${results[results.length - 1].status.toUpperCase()} ${item.id}: ${item.title}`);
  }
  return results;
}

function fullPlan(ids, reasonCodes) {
  return {
    mode: "full",
    reusedIds: [],
    rerunIds: ids.length === 0 ? ITEM_IDS.slice() : ITEM_IDS.slice(),
    reasonCodes: reasonCodes.length > 0 ? reasonCodes : ["PARTIAL_NOT_REQUESTED"],
  };
}

/**
 * 纯函数：只有 baseline/sourceTreeHash/criterionVersion/generatorVersion 完全一致
 * 且旧日志哈希存在并与落盘字节匹配时，才允许复用未请求项；否则全量重跑。
 */
export function planPartialRerun(options = {}) {
  const {
    ids = [],
    previous,
    context,
    root = ROOT,
    readBytes = (path) => readFileSync(join(root, path)),
  } = options;
  if (ids.length === 0) return fullPlan(ids, ["PARTIAL_NOT_REQUESTED"]);
  if (previous === undefined || previous === null || previous.schema !== SCHEMA) {
    return fullPlan(ids, ["PARTIAL_PREVIOUS_SCHEMA_MISMATCH"]);
  }
  const reasons = [];
  const previousContext = previous.run ?? {};
  if (previousContext.baseline?.commit !== context.baseline.commit) reasons.push("PARTIAL_BASELINE_MISMATCH");
  if (previousContext.baseline?.ref !== context.baseline.ref) reasons.push("PARTIAL_BASELINE_REF_MISMATCH");
  if (previousContext.baseline?.sourceTreeHash !== context.baseline.sourceTreeHash) {
    reasons.push("PARTIAL_SOURCE_TREE_HASH_MISMATCH");
  }
  if (previousContext.generator?.version !== context.generator.version
    || previousContext.generator?.sourceHash !== context.generator.sourceHash) {
    reasons.push("PARTIAL_GENERATOR_MISMATCH");
  }
  const previousItems = Array.isArray(previous.items) ? previous.items : [];
  if (previousItems.length !== ITEM_IDS.length) reasons.push("PARTIAL_ITEMS_INCOMPLETE");
  for (const item of previousItems) {
    if (item?.criterionVersion !== context.criterionVersion) {
      reasons.push(`PARTIAL_CRITERION_VERSION_MISMATCH:${item?.id ?? "unknown"}`);
      continue;
    }
    const commands = Array.isArray(item.commands) ? item.commands : [];
    if (commands.length === 0) reasons.push(`PARTIAL_LOG_HASH_MISSING:${item.id}`);
    for (const command of commands) {
      const digest = command?.log?.sha256;
      if (typeof digest !== "string" || !/^[0-9a-f]{64}$/i.test(digest)) {
        reasons.push(`PARTIAL_LOG_HASH_MISSING:${item.id}`);
        continue;
      }
      try {
        if (sha256Hex(readBytes(command.log.path)) !== digest.toLowerCase()) {
          reasons.push(`PARTIAL_LOG_HASH_MISMATCH:${item.id}`);
        }
      } catch {
        reasons.push(`PARTIAL_LOG_HASH_MISSING:${item.id}`);
      }
    }
  }
  if (reasons.length > 0) return fullPlan(ids, [...new Set(reasons)]);
  return {
    mode: "partial",
    reusedIds: ITEM_IDS.filter((id) => !ids.includes(id)),
    rerunIds: ITEM_IDS.filter((id) => ids.includes(id)),
    reasonCodes: [],
  };
}

export function applyAcceptedRisks(items, risks = []) {
  if (!Array.isArray(risks)) throw new TypeError("acceptedRisks 必须是数组");
  return items.map((item) => {
    const matched = risks.filter((risk) => risk?.itemId === item.id || risk?.itemId === "*");
    if (matched.length === 0) return item;
    return {
      ...item,
      reasonCodes: [...new Set([...(item.reasonCodes ?? []), "ACCEPTED_RISK_RECORDED"])],
    };
  });
}

/**
 * CI 绑定门（T-06）：声明 ciBound 的条目（AC-23/AC-24）必须绑定「本次基线 commit 的
 * 已验证 CI 证据」；ciEvidence 非 pass（unverified/fail 或 headSha 不符）时降级为 fail。
 * 只降级不升级：绝不会把 fail 改回 pass。
 */
export function applyCiEvidenceBinding(items, ciEvidence) {
  const bound = ciEvidence?.result === "pass";
  return items.map((item) => {
    if (item.ciBound !== true || bound) return item;
    if (item.status === "pass" || item.status === "unverified") {
      return {
        ...item,
        status: "fail",
        reasonCodes: [...new Set([...(item.reasonCodes ?? []), "CI_EVIDENCE_NOT_BOUND"])],
        note: `${item.note ?? ""}；CI 绑定缺失：${(ciEvidence?.reasonCodes ?? ["CI_EVIDENCE_NOT_PROVIDED"]).join(", ")}`,
      };
    }
    return item;
  });
}

export function assertAcceptedRisksDoNotUpgrade(before, after) {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  for (const item of after) {
    const prior = beforeById.get(item.id);
    if (prior !== undefined && prior.status !== "pass" && item.status === "pass") {
      throw new Error(`ACCEPTED_RISK_UPGRADED_PASS: ${item.id}`);
    }
  }
}

export function exitCodeForReport(report) {
  const badItem = report.items.some((item) => item.status !== "pass");
  return badItem || report.ciEvidence?.result === "fail" ? 1 : 0;
}

export function renderAcceptanceMarkdown(report) {
  const items = report.items ?? [];
  const count = (status) => items.filter((item) => item.status === status).length;
  const pass = count("pass");
  const fail = count("fail");
  const blocked = count("blocked");
  const unverified = count("unverified");
  const lines = [
    "# 验收报告 v2（AC-01..AC-25）",
    "",
    `- Schema：\`${report.schema}\``,
    `- Run ID：\`${report.run.id}\``,
    `- 基线：${report.run.baseline.ref} @ \`${report.run.baseline.commit}\``,
    `- 源树哈希：\`${report.run.baseline.sourceTreeHash}\``,
    `- 工作树干净：${report.run.baseline.worktreeClean ? "yes" : "no"}`,
    `- 工具链：bun=${report.run.toolchain.bun ?? "unknown"} node=${report.run.toolchain.node} packageManager=${report.run.toolchain.packageManager}`,
    `- 生成器：${report.run.generator.version} @ \`${report.run.generator.sourceHash}\``,
    `- CI 证据：${report.ciEvidence.result}（${report.ciEvidence.verifier}）${report.ciEvidence.reasonCodes.length > 0 ? `；${report.ciEvidence.reasonCodes.join(", ")}` : ""}`,
    `- 部分重跑：${report.partialRerun.mode}；复用=${report.partialRerun.reusedIds.length}；重跑=${report.partialRerun.rerunIds.length}${report.partialRerun.reasonCodes.length > 0 ? `；${report.partialRerun.reasonCodes.join(", ")}` : ""}`,
    `- 结论：pass=${pass} fail=${fail} blocked=${blocked} unverified=${unverified} 共=${items.length}`,
    "- 口径：摘要片段逐项取自本次运行的命令日志，原始字节见 evidence 路径与 SHA-256；未通过项不写 pass。",
    "",
    "| ID | 判据版本 | 结论 | 关键证据（本次日志摘要） | 原因码 |",
    "| --- | --- | --- | --- | --- |",
    ...items.map((item) => {
      const detail = `${item.evidence.join("、")}；${item.summary.replace(/\n/g, "<br>")}`;
      return `| ${item.id} | ${item.criterionVersion} | ${item.status.toUpperCase()} | ${detail.replace(/\|/g, "\\|")} | ${item.reasonCodes.join(", ")} |`;
    }),
    "",
    "## 待裁决项",
    "",
    "- 平台与 CI 绑定：AC-23/AC-24 声明 platformSensitive/ciBound，平台 target 被跳过或 CI 证据未绑定本次基线 commit 时必须 fail；历史 CI 证据（headSha 不符）一律 historical，不可补证当前结论。",
    "- 供应链与 CI 证据未通过项保持 fail/unverified，不作为任何条目 pass 依据。",
    "",
  ];
  return lines.join("\n");
}
