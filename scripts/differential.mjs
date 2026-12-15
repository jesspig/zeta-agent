import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildReport, comparePair } from "./lib/differential.ts";

const rootDir = process.cwd();
const CORPUS_PATH = join("scripts", "golden-corpus", "corpus.json");
const SINGLE_TIMEOUT_MS = 60000;

function cleanEnv() {
  const env = { ...process.env };
  delete env.ZETA_BASE_URL;
  delete env.ZETA_API_KEY;
  delete env.ZETA_MODEL;
  return env;
}

function argValue(args, name) {
  const eq = args.find((a) => a.startsWith(name + "="));
  if (eq !== undefined) return eq.slice(name.length + 1);
  const idx = args.indexOf(name);
  if (idx >= 0) return args[idx + 1];
  return undefined;
}

function parseBin(raw, flag) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    console.error(`FAIL ${flag} 不是合法 JSON 数组字符串: ${raw}`);
    process.exit(2);
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((s) => typeof s !== "string" || s === "")) {
    console.error(`FAIL ${flag} 须为非空字符串数组`);
    process.exit(2);
  }
  return parsed;
}

function runSide(prefix, argv) {
  const result = spawnSync(prefix[0], [...prefix.slice(1), ...argv], {
    cwd: rootDir,
    encoding: "utf8",
    input: "",
    env: cleanEnv(),
    timeout: SINGLE_TIMEOUT_MS,
  });
  const base = {
    exitCode: result.status ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
  if (result.error) {
    const code = result.error.code ?? "";
    if (code === "ETIMEDOUT") return { ...base, timedOut: true };
    return { ...base, spawnError: `${code} ${result.error.message}`.trim() };
  }
  return base;
}

function main() {
  const startedAt = Date.now();
  const args = process.argv.slice(2);
  const selfCheck = args.includes("--self-check");
  const binARaw = argValue(args, "--bin-a");
  const binBRaw = argValue(args, "--bin-b");
  const outPath = argValue(args, "--out");

  let mode;
  let aPrefix;
  let bPrefix;
  let aLabel;
  let bLabel;
  if (selfCheck) {
    if (binARaw !== undefined || binBRaw !== undefined) {
      console.error("FAIL --self-check 不可与 --bin-a/--bin-b 同用");
      process.exit(2);
    }
    mode = "self-check-ts";
    aPrefix = ["bun", join("apps", "zeta-cli", "src", "index.ts")];
    bPrefix = ["bun", join("apps", "zeta-cli", "src", "index.ts")];
    aLabel = "ts-a";
    bLabel = "ts-b";
  } else if (binARaw !== undefined || binBRaw !== undefined) {
    if (binARaw === undefined || binBRaw === undefined) {
      console.error("FAIL --bin-a 与 --bin-b 须同时给出");
      process.exit(2);
    }
    mode = "dual-binary";
    aPrefix = parseBin(binARaw, "--bin-a");
    bPrefix = parseBin(binBRaw, "--bin-b");
    aLabel = aPrefix.join(" ");
    bLabel = bPrefix.join(" ");
  } else {
    console.error("用法: bun scripts/differential.mjs --self-check [--out <path>] | --bin-a <json数组> --bin-b <json数组> [--out <path>]");
    process.exit(2);
  }

  let corpus;
  try { corpus = JSON.parse(readFileSync(join(rootDir, CORPUS_PATH), "utf8")); } catch (err) {
    console.error(`FAIL 读取语料失败 ${CORPUS_PATH}: ${err.message}`);
    process.exit(2);
  }
  const vectors = corpus.vectors;
  const entries = [];
  for (const vector of vectors) {
    const a = runSide(aPrefix, vector.argv);
    const b = runSide(bPrefix, vector.argv);
    const entry = comparePair(vector.id, a, b);
    entries.push(entry);
    if (entry.status === "equal") console.log(`EQUAL ${vector.id}${entry.categories.length > 0 ? " [" + entry.categories.join(",") + "]" : ""}`);
    else console.log(`DIFF ${vector.id} [${entry.categories.join(",")}] ${entry.detail}`);
  }
  const report = buildReport({ mode, aLabel, bLabel, corpusVersion: corpus.corpusVersion }, entries);
  const elapsedMs = Date.now() - startedAt;
  const fullReport = {
    ...report,
    note: "子集=全集 v1：驱动全部冻结向量 argv 双跑比对",
    elapsedMs,
  };
  console.log(`mode=${report.mode} a=${report.aLabel} b=${report.bLabel} corpusVersion=${report.corpusVersion}`);
  console.log(`total=${report.total} equal=${report.equal} failed=${report.failed} byCategory=${JSON.stringify(report.byCategory)}`);
  console.log(`elapsedMs=${elapsedMs}`);
  if (outPath !== undefined) {
    const dest = join(rootDir, outPath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, JSON.stringify(fullReport, null, 2) + "\n", "utf8");
    console.log(`report: ${outPath}`);
  } else {
    console.log("report: (未给 --out，仅打印摘要)");
  }
  if (report.failed > 0) process.exit(1);
}

main();
