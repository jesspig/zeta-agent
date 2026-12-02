/**
 * T-02 测试完整性纯函数：skip 零容忍与去伪锚点按文件计数。
 * 所有 I/O 由 scripts/gate-*.mjs 在系统边界完成。
 */
export interface TestSource {
  readonly path: string;
  readonly content: string;
}

/** 去注释但保留字符串内容：计数 allow-once 这类字符串锚点时必须保留字面量。 */
function stripComments(source: string): string {
  let out = "";
  let mode: "code" | "line" | "block" | "single" | "double" | "template" = "code";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = i + 1 < source.length ? source[i + 1] : "";
    if (mode === "code") {
      if (ch === "/" && next === "/") { mode = "line"; i += 2; continue; }
      if (ch === "/" && next === "*") { mode = "block"; i += 2; continue; }
      if (ch === "'") { mode = "single"; out += ch; i += 1; continue; }
      if (ch === "\"") { mode = "double"; out += ch; i += 1; continue; }
      if (ch === "`") { mode = "template"; out += ch; i += 1; continue; }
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
      if (ch === "*" && next === "/") { mode = "code"; i += 2; } else i += 1;
      continue;
    }
    out += ch;
    if (ch === "\\" && i + 1 < source.length) { out += source[i + 1]!; i += 2; continue; }
    if ((mode === "single" && ch === "'") || (mode === "double" && ch === "\"") || (mode === "template" && ch === "`")) mode = "code";
    i += 1;
  }
  return out;
}

const SKIP_TEST_CALL =
  /\b(?:test|it|describe|suite)\b(?:\s*\.\s*[A-Za-z_$][\w$]*\s*\([^)]*\))*\s*\.\s*(?:skip|skipIf|todo)\s*\(|\b(?:xit|xdescribe)\s*\(/g;

/** skip 是零容忍门：静态 skip/skipIf 标记与运行时 skip 数都必须为零，没有配置豁免。 */
export function findSkippedTests(sources: readonly TestSource[]): { path: string; match: string }[] {
  const found: { path: string; match: string }[] = [];
  for (const source of sources) {
    const text = stripCommentsAndLiterals(source.content);
    for (const match of text.matchAll(SKIP_TEST_CALL)) {
      found.push({ path: source.path, match: match[0].trim() });
    }
  }
  return found;
}

function stripCommentsAndLiterals(source: string): string {
  let out = "";
  let mode: "code" | "line" | "block" | "single" | "double" | "template" = "code";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = i + 1 < source.length ? source[i + 1] : "";
    if (mode === "code") {
      if (ch === "/" && next === "/") { mode = "line"; i += 2; continue; }
      if (ch === "/" && next === "*") { mode = "block"; i += 2; continue; }
      if (ch === "'") { mode = "single"; i += 1; out += " "; continue; }
      if (ch === "\"") { mode = "double"; i += 1; out += " "; continue; }
      if (ch === "`") { mode = "template"; i += 1; out += " "; continue; }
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
      if (ch === "*" && next === "/") { mode = "code"; i += 2; } else i += 1;
      continue;
    }
    if (ch === "\\") { i += 2; continue; }
    if ((mode === "single" && ch === "'") || (mode === "double" && ch === "\"")) { mode = "code"; i += 1; continue; }
    if (mode === "template" && ch === "`") { mode = "code"; i += 1; continue; }
    i += 1;
  }
  return out;
}

/** 语法级通用词不是去伪锚点；锚点必须指向具体 API、夹具或断言语义。 */
const PSEUDO_MARKERS = new Set([
  "await", "expect(", "test(", "it(", "describe(", "toBe(", "async", "return", "true", "false",
]);

interface RequiredMarker {
  readonly file: string;
  readonly kind: string;
  readonly markers: readonly string[];
  readonly minCounts?: Readonly<Record<string, number>>;
}

interface MarkerCheck {
  readonly file: string;
  readonly kind: string;
  readonly marker: string;
  readonly count: number;
  readonly minCount: number;
  readonly ok: boolean;
}

/** 按「文件 × 标记」计数，注释中的示例不计入；配置里出现伪标记直接抛错。 */
export function checkRequiredMarkers(
  sources: readonly TestSource[],
  requirements: readonly RequiredMarker[]
): MarkerCheck[] {
  const checks: MarkerCheck[] = [];
  for (const requirement of requirements) {
    for (const marker of requirement.markers) {
      if (PSEUDO_MARKERS.has(marker)) {
        throw new Error(`PSEUDO_MARKER: ${requirement.file}: ${marker}`);
      }
      const minCount = requirement.minCounts?.[marker] ?? 1;
      if (!Number.isInteger(minCount) || minCount < 1) {
        throw new Error(`INVALID_MARKER_MIN_COUNT: ${requirement.file}:${marker}`);
      }
      const source = sources.find((item) => item.path === requirement.file);
      const content = source === undefined ? "" : stripComments(source.content);
      const count = content.split(marker).length - 1;
      checks.push({
        file: requirement.file,
        kind: requirement.kind,
        marker,
        count,
        minCount,
        ok: count >= minCount,
      });
    }
  }
  return checks;
}
