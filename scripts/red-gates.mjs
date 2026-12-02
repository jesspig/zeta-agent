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
 *   NEEDS_FIXTURE 如实列为缺夹具，不参与红绿判定，也不冒充通过。
 * 锚点：expectation 必须用 anchor(file, symbol) 生成「文件#符号」，禁止改回行号范围。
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
const { assessLedger, classifyCase, summarize } = await import("./red-cases/ledger.mjs");

async function runCase(path) {
  const started = Date.now();
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`CASE_TIMEOUT_${TIMEOUT_MS}MS`)), TIMEOUT_MS);
  });
  try {
    const mod = await import(path);
    const gate = mod.default ?? {};
    if (typeof gate.needsFixture === "string" && gate.needsFixture.length > 0) {
      return classifyCase(gate, path, undefined, 0);
    }
    if (typeof gate.probe !== "function") {
      return classifyCase(gate, path, undefined, Date.now() - started);
    }
    const result = await Promise.race([gate.probe(), timeout]);
    return classifyCase(gate, path, result, Date.now() - started);
  } catch (error) {
    return {
      id: path,
      status: "BROKEN",
      expected: "red",
      expectation: "",
      anchored: false,
      actual: error instanceof Error ? `${error.name}: ${error.message}` : summarize(error),
      reason: "case 执行异常；归 BROKEN，不视为 RED",
      evidence: path,
      elapsedMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

const results = [];
for (const path of CASES) results.push(await runCase(path));

console.log("=== RED 反例门（bun scripts/red-gates.mjs） ===");
console.log("四态：RED 缺陷仍在 / GREEN 已修复 / BROKEN 跑不起来 / NEEDS_FIXTURE 待夹具；BROKEN 与锚点缺失计为门失败");
for (const result of results) {
  console.log("");
  console.log(`[${result.status}] ${result.id} (expected=${result.expected}, ${result.elapsedMs}ms)`);
  console.log(`  期望: ${result.expectation || "无"}`);
  console.log(`  实际: ${result.actual}`);
  console.log(`  原因: ${result.reason || "无"}`);
  console.log(`  证据: ${result.evidence}`);
  if (!result.anchored) console.log("  提示: expectation 必须用 anchor(file, symbol)，且不得含行号范围");
}

const { counts, mismatches, total } = assessLedger(results);
console.log("");
console.log(
  `=== 汇总: ${total} cases / RED ${counts.red} / GREEN ${counts.green} / BROKEN ${counts.broken} / NEEDS_FIXTURE ${counts.needsFixture} / 锚点缺失 ${counts.unanchored} ===`
);
if (mismatches.length > 0) {
  for (const item of mismatches) console.error("FAIL " + item);
  process.exit(1);
}
console.log("PASS 台账与实测一致：每个 case 都符合其 expected 声明且使用稳定锚点");
// 反例仍在时退出 0：本门判定的是「台账是否可信」，不是「缺陷是否清零」。
process.exit(0);
