import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateCounts, parseBunTestCounts, parseCppSummary } from "./lib/test-counts.ts";
import { findSkippedTests } from "./lib/test-integrity.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS = [".spec.ts", ".test.ts", ".spec.tsx", ".test.tsx", ".spec.mjs", ".test.mjs"];
const EXCLUDED_DIRS = new Set(["node_modules", ".git", "dist", "reports", ".worktrees", ".handoff"]);
const MAX_BUFFER = 64 * 1024 * 1024;

function collectTestSources(dir, output = []) {
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectTestSources(full, output);
    else if (EXTENSIONS.some((ext) => entry.endsWith(ext))) output.push(full);
  }
  return output;
}

function readBaseline() {
  const baselinePath = join(root, "scripts", "test-baseline.json");
  try {
    const parsed = JSON.parse(readFileSync(baselinePath, "utf8"));
    return { baseline: { pass: Number(parsed.pass) || 0, files: Number(parsed.files) || 0 }, error: null };
  } catch (error) {
    return { baseline: { pass: 0, files: 0 }, error };
  }
}

function parseCppBinaryArg(argv) {
  const inline = argv.find((arg) => arg.startsWith("--cpp-binary="));
  if (inline !== undefined) return inline.slice("--cpp-binary=".length);
  const index = argv.indexOf("--cpp-binary");
  if (index >= 0) return argv[index + 1] ?? null;
  return null;
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: process.platform === "win32", cwd: root, maxBuffer: MAX_BUFFER });
  return { code: result.status ?? -1, out: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

const { baseline, error: baselineError } = readBaseline();
const bunTest = run("bun", ["test"]);
const bun = parseBunTestCounts(bunTest.out);

const sources = collectTestSources(root)
  .map((path) => ({
    path: relative(root, path).split(sep).join("/"),
    content: readFileSync(path, "utf8"),
  }))
  .sort((a, b) => a.path.localeCompare(b.path));
const skipped = findSkippedTests(sources).length;

let cpp = null;
const cppBinaryArg = parseCppBinaryArg(process.argv.slice(2));
if (cppBinaryArg !== null) {
  const cppBinaryPath = resolve(root, cppBinaryArg);
  if (existsSync(cppBinaryPath)) {
    const cppRun = spawnSync(cppBinaryPath, [], { encoding: "utf8", cwd: root, maxBuffer: MAX_BUFFER });
    const cppOut = `${cppRun.stdout ?? ""}\n${cppRun.stderr ?? ""}`;
    cpp = parseCppSummary(cppOut);
    if (cpp === null) {
      console.error(`WARN C++ 二进制已运行但无 SUMMARY 行（退出码 ${cppRun.status ?? -1}），按缺席降级`);
    }
  } else {
    console.error(`WARN C++ 二进制不存在: ${cppBinaryArg}，按缺席降级`);
  }
}

const problems = evaluateCounts({ bun, cpp, baseline, skipped });
if (baselineError !== null) {
  problems.push(`无法读取 scripts/test-baseline.json: ${baselineError.message}`);
}

if (bun !== null) {
  console.log(`BUN pass=${bun.pass} fail=${bun.fail} files=${bun.files} skipped=${skipped}`);
} else {
  console.log(`BUN absent skipped=${skipped}`);
}
if (cpp !== null) {
  console.log(`CPP pass=${cpp.pass} fail=${cpp.fail} total=${cpp.total}`);
} else {
  console.log("CPP absent");
}
for (const problem of problems) console.error(`PROBLEM ${problem}`);
console.log(problems.length === 0 ? "COUNT_GATE=PASS" : "COUNT_GATE=FAIL");
if (problems.length > 0) process.exit(1);
