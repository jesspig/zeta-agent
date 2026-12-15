interface BunTestCounts {
  readonly pass: number;
  readonly fail: number;
  readonly files: number;
}

interface CppTestSummary {
  readonly pass: number;
  readonly fail: number;
  readonly total: number;
}

interface CountBaseline {
  readonly pass: number;
  readonly files: number;
}

interface CountEvaluationInput {
  readonly bun: BunTestCounts | null;
  readonly cpp: CppTestSummary | null;
  readonly baseline: CountBaseline;
  readonly skipped: number;
}

function lastCapturedNumber(text: string, pattern: RegExp): number | null {
  let value: number | null = null;
  for (const match of text.matchAll(pattern)) {
    value = Number(match[1]);
  }
  return value;
}

export function parseBunTestCounts(text: string): BunTestCounts | null {
  const pass = lastCapturedNumber(text, /(\d+)\s+pass/g);
  const fail = lastCapturedNumber(text, /(\d+)\s+fail/g);
  const files = lastCapturedNumber(text, /Ran\s+\d+\s+tests across\s+(\d+)\s+files?/g);
  if (pass === null || fail === null || files === null) return null;
  return { pass, fail, files };
}

export function parseCppSummary(text: string): CppTestSummary | null {
  const pattern = /SUMMARY\s+pass=(\d+)\s+fail=(\d+)\s+total=(\d+)/g;
  let summary: CppTestSummary | null = null;
  for (const match of text.matchAll(pattern)) {
    summary = { pass: Number(match[1]), fail: Number(match[2]), total: Number(match[3]) };
  }
  return summary;
}

export function evaluateCounts(input: CountEvaluationInput): string[] {
  const problems: string[] = [];
  if (input.bun === null) {
    problems.push("bun test 计数无法从输出解析");
  } else {
    if (input.bun.files < input.baseline.files) {
      problems.push(`测试文件数低于基线: ${input.bun.files} < ${input.baseline.files}`);
    }
    if (input.bun.pass < input.baseline.pass) {
      problems.push(`通过数低于基线: ${input.bun.pass} < ${input.baseline.pass}`);
    }
  }
  if (input.skipped > 0) {
    problems.push(`存在跳过标记 ${input.skipped} 处（本仓无跳过登记表，未登记跳过计入问题）`);
  }
  if (input.cpp !== null && input.cpp.fail > 0) {
    problems.push(`C++ 测试存在失败: ${input.cpp.fail}`);
  }
  return problems;
}
