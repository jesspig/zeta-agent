import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildManifest, compareVectorOutput, hashVector, normalizeStdout, verifyManifest } from "./lib/golden-corpus.ts";

const CORPUS_DIR = join("scripts", "golden-corpus");
const CORPUS_PATH = join(CORPUS_DIR, "corpus.json");
const MANIFEST_PATH = join(CORPUS_DIR, "manifest.json");
const ENTRY = join("apps", "zeta-cli", "src", "index.ts");
const rootDir = process.cwd();

const VECTOR_INPUTS = [
  { id: "print-basic", mode: "print", argv: ["--headless", "hello golden"] },
  { id: "print-unicode", mode: "print", argv: ["--headless", "你好，金标准"] },
  { id: "print-empty", mode: "print", argv: ["--headless", ""] },
  { id: "print-special", mode: "print", argv: ["--headless", "a+b=c? 100% & <ok>"] },
  { id: "json-basic", mode: "json", argv: ["--json", "hello golden"] },
  { id: "json-unicode", mode: "json", argv: ["--json", "你好，金标准"] },
  { id: "json-empty", mode: "json", argv: ["--json"] },
  { id: "rpc-readiness", mode: "rpc", argv: ["--rpc", JSON.stringify({ type: "probe", probe: "readiness" })] },
  { id: "rpc-liveness", mode: "rpc", argv: ["--rpc", JSON.stringify({ type: "probe", probe: "liveness" })] },
  { id: "rpc-unknown-probe", mode: "rpc", argv: ["--rpc", JSON.stringify({ type: "probe", probe: "unknown" })] },
  { id: "version", mode: "info", argv: ["--version"] },
  { id: "unknown-option", mode: "error", argv: ["--bogus"], stderrIncludes: "UNKNOWN_OPTION: --bogus" },
  { id: "mutually-exclusive", mode: "error", argv: ["--headless", "--json", "x"], stderrIncludes: "MUTUALLY_EXCLUSIVE_FLAGS" },
  { id: "rpc-bad-json", mode: "error", argv: ["--rpc", "not-json"], stderrIncludes: "帧解析失败" },
];
const CORPUS_NOTE = "echo 档位冻结向量（v1）：期望输出只钉 stdout 帧与退出码；stderr 的模型配置通知行不入语料，错误向量只断言 stderr 片段；探针 configDigest 与 capability 因含上游目录/能力证据数据不入语料";

function cleanEnv() {
  const env = { ...process.env };
  delete env.ZETA_BASE_URL;
  delete env.ZETA_API_KEY;
  delete env.ZETA_MODEL;
  return env;
}

function runArgv(argv) {
  const result = spawnSync("bun", [ENTRY, ...argv], {
    cwd: rootDir,
    encoding: "utf8",
    input: "",
    env: cleanEnv(),
    timeout: 120000,
  });
  if (result.error) throw result.error;
  return { exitCode: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function readJson(path) {
  return JSON.parse(readFileSync(join(rootDir, path), "utf8"));
}

function freeze() {
  const vectors = [];
  for (const input of VECTOR_INPUTS) {
    const actual = runArgv(input.argv);
    if (input.stderrIncludes !== undefined && !actual.stderr.includes(input.stderrIncludes)) {
      console.error(`FREEZE_ABORT ${input.id} stderr 缺期望片段 ${JSON.stringify(input.stderrIncludes)}，实得: ${actual.stderr.trim().slice(0, 200)}`);
      process.exit(1);
    }
    const core = {
      id: input.id,
      mode: input.mode,
      argv: input.argv,
      expectedExitCode: actual.exitCode,
      expectedStdoutLines: normalizeStdout(actual.stdout),
      ...(input.stderrIncludes === undefined ? {} : { expectedStderrIncludes: input.stderrIncludes }),
    };
    vectors.push({ ...core, sha256: hashVector(core) });
    console.log(`FROZEN ${input.id} exit=${actual.exitCode} lines=${core.expectedStdoutLines.length}`);
  }
  const corpus = { schema: 1, corpusVersion: 1, note: CORPUS_NOTE, vectors };
  const manifest = buildManifest(corpus);
  mkdirSync(join(rootDir, CORPUS_DIR), { recursive: true });
  writeFileSync(join(rootDir, CORPUS_PATH), JSON.stringify(corpus, null, 2) + "\n", "utf8");
  writeFileSync(join(rootDir, MANIFEST_PATH), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(`FREEZE_OK vectors=${vectors.length} corpusSha256=${manifest.corpusSha256}`);
}

function loadCorpusAndManifest() {
  if (!existsSync(join(rootDir, CORPUS_PATH)) || !existsSync(join(rootDir, MANIFEST_PATH))) {
    console.error(`MISSING 语料或清单不存在，先运行 --freeze`);
    process.exit(2);
  }
  return { corpus: readJson(CORPUS_PATH), manifest: readJson(MANIFEST_PATH) };
}

function checkOnly() {
  const { corpus, manifest } = loadCorpusAndManifest();
  const problems = verifyManifest(corpus, manifest);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    process.exit(1);
  }
  console.log(`OK manifest vectors=${corpus.vectors.length} corpusVersion=${corpus.corpusVersion} corpusSha256=${manifest.corpusSha256}`);
}

function replay() {
  const { corpus, manifest } = loadCorpusAndManifest();
  const manifestProblems = verifyManifest(corpus, manifest);
  if (manifestProblems.length > 0) {
    for (const problem of manifestProblems) console.error(`FAIL ${problem}`);
    process.exit(1);
  }
  let failures = 0;
  for (const vector of corpus.vectors) {
    const actual = runArgv(vector.argv);
    const problems = compareVectorOutput(vector, actual);
    if (problems.length === 0) {
      console.log(`PASS ${vector.id}`);
    } else {
      failures += 1;
      for (const problem of problems) console.log(`FAIL ${vector.id} ${problem}`);
    }
  }
  console.log(`REPLAY vectors=${corpus.vectors.length} failures=${failures}`);
  if (failures > 0) process.exit(1);
}

if (!existsSync(join(rootDir, ENTRY))) {
  console.error(`MISSING 入口不存在: ${ENTRY}（须在项目根运行）`);
  process.exit(2);
}
if (process.argv.includes("--freeze")) freeze();
else if (process.argv.includes("--replay")) replay();
else if (process.argv.includes("--check")) checkOnly();
else console.log("用法: bun scripts/golden-corpus.mjs --freeze|--replay|--check");
