import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argPass = process.argv.find((a) => a.startsWith("--pass="));
const argFiles = process.argv.find((a) => a.startsWith("--files="));
const update = process.argv.includes("--update");
// 基线与源同源：scripts/test-baseline.json 由 --update 生成，记录精确 pass 与 files。
// 参数只允许上调，防止用更小的数字绕过下限；基线只允许在测试增加后收紧。
const baselinePath = resolve(dirname(fileURLToPath(import.meta.url)), "test-baseline.json");
let fileBaseline = { pass: 0, files: 0 };
try {
  fileBaseline = JSON.parse(readFileSync(baselinePath, "utf8"));
} catch {
  if (!update) {
    console.error("FAIL 无法读取 scripts/test-baseline.json；先运行 --update 生成基线");
    process.exit(2);
  }
}
const BASELINE = {
  pass: Math.max(fileBaseline.pass, argPass ? Number(argPass.split("=")[1]) : 0),
  fail: 0,
  files: Math.max(fileBaseline.files, argFiles ? Number(argFiles.split("=")[1]) : 0),
};
const CORE_PACKAGE_DIRS = [
  "packages/components/cordis/",
  "packages/components/events/",
  "packages/agent-framework/",
  "packages/agent/",
  "packages/components/security/",
  "packages/components/observability/",
  "packages/deploy/",
];

function fail(msg) {
  console.error(`FAIL ${msg}`);
  process.exit(1);
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

// 核心包覆盖用 JUnit 报告核对：默认 reporter 在非 TTY 下不打印测试文件路径，
// 只凭控制台字符串会把「已执行」误判为缺失。报告写系统临时目录，用完即删。
const reportDir = mkdtempSync(join(tmpdir(), "zeta-zero-regression-"));
const reportPath = join(reportDir, "junit.xml");
const bunTest = run("bun", ["test", "--reporter=junit", `--reporter-outfile="${reportPath}"`]);
let junitReport = "";
try {
  junitReport = readFileSync(reportPath, "utf8");
} catch {
  // 报告缺失时 junitReport 保持空串，下面的核心包检查会明确失败。
} finally {
  rmSync(reportDir, { recursive: true, force: true });
}
if (bunTest.code !== 0) {
  console.error(bunTest.out);
  fail(`bun test 退出码非 0: ${bunTest.code}`);
}

const passMatch = /(\d+)\s+pass/.exec(bunTest.out);
const failMatch = /(\d+)\s+fail/.exec(bunTest.out);
const filesMatch = /Ran\s+\d+\s+tests across\s+(\d+)\s+files?/.exec(bunTest.out);
if (!passMatch || !failMatch || !filesMatch) {
  console.error(bunTest.out);
  fail("无法从 bun test 输出解析 pass/fail/files");
}

const current = {
  pass: Number(passMatch[1]),
  fail: Number(failMatch[1]),
  files: Number(filesMatch[1]),
};
if (update) {
  writeFileSync(
    baselinePath,
    JSON.stringify({ note: "零回归基线：由 --update 生成，pass 与 files 均为精确值，只允许上调。", pass: current.pass, files: current.files }, null, 2) + "\n",
    "utf8"
  );
  console.log(`PASS 已写入零回归基线 ${current.pass} pass / ${current.files} files`);
}

console.log(`基线: ${BASELINE.pass} pass / ${BASELINE.fail} fail / ${BASELINE.files} files`);
if (update) process.exit(0);
console.log(`当前: ${current.pass} pass / ${current.fail} fail / ${current.files} files`);

if (current.fail !== 0) fail(`存在失败测试: ${current.fail}`);
if (current.pass < BASELINE.pass) fail(`通过数低于基线: ${current.pass} < ${BASELINE.pass}`);
if (current.files < BASELINE.files) fail(`测试文件数低于基线: ${current.files} < ${BASELINE.files}`);

if (update) {
  writeFileSync(
    baselinePath,
    JSON.stringify({ note: "零回归基线：由 --update 生成，pass 与 files 均为精确值，只允许上调。", pass: current.pass, files: current.files }, null, 2) + "\n",
    "utf8"
  );
  console.log(`PASS 已写入零回归基线 ${current.pass} pass / ${current.files} files`);
}

const normalizedOutput = junitReport.replaceAll("\\", "/");
for (const directory of CORE_PACKAGE_DIRS) {
  if (!normalizedOutput.includes(directory)) {
    console.error(junitReport === "" ? "(JUnit 报告为空)" : `(JUnit 报告未包含该目录，共 ${junitReport.length} 字节)`);
    fail(`bun test 输出缺少核心包目录: ${directory}`);
  }
}

console.log("PASS 核心语义零回归：通过数/文件数不低于基线，核心包测试均存在且全绿");
