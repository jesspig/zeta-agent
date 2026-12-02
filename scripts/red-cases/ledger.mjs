/**
 * RED 台账纯判定：四态分类、锚点校验与一致性裁决。I/O 与 case 执行留在 red-gates.mjs。
 */
const LEGACY_ANCHOR = /:[0-9]+(?:-[0-9]+)?(?![0-9])/;
const ANCHOR = /(?:^|[\s(])([^\s#()]+\.(?:ts|tsx|mjs|js))#([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g;

function expectationAnchors(expectation) {
  if (typeof expectation !== "string") return [];
  return [...expectation.matchAll(ANCHOR)].map((match) => ({ file: match[1], symbol: match[2] }));
}

/** expectation 必须至少含一个 anchor(file, symbol)，且不得回退到行号范围。 */
function isAnchoredExpectation(expectation) {
  return typeof expectation === "string" && expectationAnchors(expectation).length > 0 && !LEGACY_ANCHOR.test(expectation);
}

/** case 的锚点、expected 与 needsFixture 声明统一在这里解释。 */
export function classifyCase(gate, path, result, elapsedMs) {
  const expectation = typeof gate.expectation === "string" ? gate.expectation : "";
  const expected = gate.expected === "green" ? "green" : "red";
  const evidence = typeof gate.evidence === "string" && gate.evidence.length > 0 ? gate.evidence : path;
  const needsFixture = typeof gate.needsFixture === "string" && gate.needsFixture.length > 0 ? gate.needsFixture : "";
  const anchored = isAnchoredExpectation(expectation);
  if (needsFixture) {
    return { id: gate.id ?? path, status: "NEEDS_FIXTURE", expected, expectation, anchored, actual: "needs fixture", reason: needsFixture, evidence, elapsedMs };
  }
  if (typeof gate.probe !== "function") {
    return { id: gate.id ?? path, status: "BROKEN", expected, expectation, anchored, actual: "undefined", reason: "case 未导出 default.probe", evidence: path, elapsedMs };
  }
  if (
    result !== null &&
    typeof result === "object" &&
    typeof result.green === "boolean" &&
    "actual" in result &&
    "reason" in result &&
    "evidence" in result
  ) {
    return {
      id: gate.id ?? path,
      status: result.green ? "GREEN" : "RED",
      expected,
      expectation,
      anchored,
      actual: summarize(result.actual),
      reason: result.reason,
      evidence: result.evidence,
      elapsedMs,
    };
  }
  return { id: gate.id ?? path, status: "BROKEN", expected, expectation, anchored, actual: summarize(result), reason: "case 返回值不符合 {green, actual, reason, evidence} 契约", evidence: path, elapsedMs };
}

export function summarize(value) {
  if (value === undefined) return "undefined";
  try { return JSON.stringify(value); } catch { return String(value); }
}

/** 四态计数与裁决：NEEDS_FIXTURE 不参与红绿判定，但锚点缺失与 BROKEN 一律失败。 */
export function assessLedger(results) {
  const counts = { red: 0, green: 0, broken: 0, needsFixture: 0, unanchored: 0 };
  const mismatches = [];
  for (const result of results) {
    if (!result.anchored) counts.unanchored += 1;
    if (!result.anchored) mismatches.push(`${result.id}：expectation 未使用 anchor(file, symbol) 或仍含行号锚点`);
    if (result.status === "BROKEN") { counts.broken += 1; mismatches.push(`${result.id}：BROKEN，case 无法执行`); continue; }
    if (result.status === "NEEDS_FIXTURE") { counts.needsFixture += 1; continue; }
    counts[result.status.toLowerCase()] += 1;
    if (result.expected === "red" && result.status === "GREEN") mismatches.push(`${result.id}：预期 RED 实为 GREEN，需更新台账`);
    if (result.expected === "green" && result.status === "RED") mismatches.push(`${result.id}：预期 GREEN 实为 RED，判定为回归`);
  }
  return { counts, mismatches, total: results.length };
}
