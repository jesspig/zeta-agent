/**
 * RED 反例门（四态台账）。
 *
 * 用法：bun scripts/red-gates.mjs
 * 状态含义：
 *   RED    反例仍然复现（缺陷存在）
 *   GREEN  反例不再复现（缺陷已修复，或 case 本身不再适用）
 *   BROKEN case 无法执行：导入失败、执行异常或返回结构不合契约
 *   NEEDS_FIXTURE case 声明依赖未提供的 fixture，本轮不参与判定
 * 判定：
 *   每个 case 用 expected 字段声明预期（red 或 green，默认 red）。
 *   expected=red 且实测 RED => 符合预期；实测 GREEN => 预期不符，必须更新台账。
 *   expected=green 且实测 GREEN => 符合预期；实测 RED => 回归，必须失败。
 *   BROKEN 一律计为门失败，不再混入 RED 计数。
 * 锚点：expectation 使用 anchor() 生成「文件#符号」，禁止再写行号范围。
 */
const CASES = [
  "./red-cases/loop-decision-end-followup.case.mjs",
  "./red-cases/fiber-update-active-consumer.case.mjs",
  "./red-cases/fiber-target-change-disposer.case.mjs",
  "./red-cases/research-pipeline-seal-transfer.case.mjs",
  "./red-cases/session-agent-restore.case.mjs",
  "./red-cases/compaction-second-request.case.mjs",
  "./red-cases/tenant-origin-missing.case.mjs",
  "./red-cases/egress-redirect-hop.case.mjs",
  "./red-cases/plugin-host-escape.case.mjs",
  "./red-cases/durable-idempotent-settle.case.mjs",
  "./red-cases/tenant-realm-breach.case.mjs",
  "./red-cases/daemon-lease-probe-tls.case.mjs",
  "./red-cases/session-cas-lease-and-bad-frame.case.mjs",
  "./red-cases/mcp-schema-oauth.case.mjs",
  "./red-cases/t20-profile-conformance.case.mjs",
  "./red-cases/t22-evidence-observability-orchestration.case.mjs",
  "./red-cases/t23-tui-cli-pty.case.mjs",
  "./red-cases/t24-target-runtime-staged-release.case.mjs",
];

const { TIMEOUT_MS } = await import("./red-cases/common.mjs");
const LEGACY_ANCHOR = /:[0-9]+(-[0-9]+)?(?![0-9])/;

function summarize(value) {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

async function runCase(path) {
  const started = Date.now();
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`CASE_TIMEOUT_${TIMEOUT_MS}MS`)), TIMEOUT_MS);
  });
  try {
    const mod = await import(path);
    const gate = mod.default;
    if (gate === undefined || typeof gate.probe !== "function") {
      return { id: path, status: "BROKEN", expected: "red", expectation: "", reason: "case 未导出 default.probe", evidence: path, legacyAnchor: false, elapsedMs: Date.now() - started };
    }
    const result = await Promise.race([gate.probe(), timeout]);
    const elapsedMs = Date.now() - started;
    const expectation = typeof gate.expectation === "string" ? gate.expectation : "";
    const expected = gate.expected === "green" ? "green" : "red";
    const shapeValid =
      result !== null &&
      typeof result === "object" &&
      typeof result.green === "boolean" &&
      "actual" in result &&
      "reason" in result &&
      "evidence" in result;
    if (!shapeValid) {
      return { id: gate.id ?? path, status: "BROKEN", expected, expectation, actual: summarize(result), reason: "case 返回值不符合 {green, actual, reason, evidence} 契约", evidence: path, legacyAnchor: LEGACY_ANCHOR.test(expectation), elapsedMs };
    }
    return {
      id: gate.id ?? path,
      status: result.green ? "GREEN" : "RED",
      expected,
      expectation,
      actual: summarize(result.actual),
      reason: result.reason,
      evidence: result.evidence,
      legacyAnchor: LEGACY_ANCHOR.test(expectation),
      elapsedMs,
    };
  } catch (error) {
    return {
      id: path,
      status: "BROKEN",
      expected: "red",
      expectation: "",
      actual: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      reason: "case 执行异常；归 BROKEN，不视为 RED",
      evidence: path,
      legacyAnchor: false,
      elapsedMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

const results = [];
for (const path of CASES) {
  results.push(await runCase(path));
}

console.log("=== RED 反例门（bun scripts/red-gates.mjs） ===");
console.log("四态：RED 缺陷仍在 / GREEN 已修复 / BROKEN 跑不起来 / NEEDS_FIXTURE 待夹具；BROKEN 计为门失败");
for (const result of results) {
  console.log("");
  console.log(`[${result.status}] ${result.id} (expected=${result.expected}, ${result.elapsedMs}ms)`);
  console.log(`  期望: ${result.expectation || "无"}`);
  console.log(`  实际: ${result.actual}`);
  console.log(`  原因: ${result.reason || "无"}`);
  console.log(`  证据: ${result.evidence}`);
  if (result.legacyAnchor) console.log("  提示: expectation 仍含行号锚点，请改用 anchor(文件, 符号)");
}

const counts = { red: 0, green: 0, broken: 0 };
for (const r of results) counts[r.status.toLowerCase()] += 1;

const mismatches = [];
for (const r of results) {
  if (r.status === "BROKEN") { mismatches.push(r.id + "：BROKEN，case 无法执行"); continue; }
  if (r.expected === "red" && r.status === "GREEN") mismatches.push(r.id + "：预期 RED 实为 GREEN，需更新台账");
  if (r.expected === "green" && r.status === "RED") mismatches.push(r.id + "：预期 GREEN 实为 RED，判定为回归");
}
const legacyCount = results.filter((r) => r.legacyAnchor).length;

console.log("");
console.log(`=== 汇总: ${results.length} cases / RED ${counts.red} / GREEN ${counts.green} / BROKEN ${counts.broken} / 行号锚点遗留 ${legacyCount} ===`);
if (mismatches.length > 0) {
  for (const item of mismatches) console.error("FAIL " + item);
  process.exit(1);
}
console.log("PASS 台账与实测一致：每个 case 都符合其 expected 声明");
// 反例仍在时退出 0：本门判定的是「台账是否可信」，不是「缺陷是否清零」。
process.exit(0);
