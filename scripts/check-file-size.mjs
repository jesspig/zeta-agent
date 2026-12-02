#!/usr/bin/env bun
// 结构门：文件行数棘轮。
// 约定：非测试源文件不超过 500 行；测试文件不超过 900 行（仅防极端膨胀）。
// 基线 scripts/file-size-baseline.json 记录存量违规文件与行数，只允许下降：
//   - 不在基线中的超限文件 => 新增违规，失败
//   - 行数高于基线值 => 反弹，失败
//   - 行数低于基线值 => 允许，提示用 --update 收紧基线
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const rootIndex = args.indexOf("--root");
if (rootIndex >= 0) {
  const value = args[rootIndex + 1];
  if (value === undefined || value.startsWith("--")) {
    console.error("FAIL --root 需要一个目录参数");
    process.exit(2);
  }
}
const root = rootIndex >= 0 ? resolve(process.cwd(), args[rootIndex + 1]) : scriptRoot;
const baselinePath = join(root, "scripts", "file-size-baseline.json");
const LIMIT_SOURCE = 500;
const LIMIT_TEST = 900;
const ROOTS = ["packages", "apps", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", ".git", ".handoff", ".worktrees"]);
const EXT = /\.(ts|tsx|mjs|js)$/;
const IS_TEST = /\.(spec|test)\.(ts|tsx|mjs|js)$/;
const IS_GENERATED = /\.generated\.(ts|tsx|mjs|js)$/;

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
    } else if (entry.isFile()) {
      const full = join(dir, entry.name);
      if (!EXT.test(entry.name)) continue;
      if (IS_GENERATED.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

function countLines(file) {
  const text = readFileSync(file, "utf8");
  if (text.length === 0) return 0;
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

const update = args.includes("--update");
const baselineIndex = args.indexOf("--baseline");
const customBaseline = baselineIndex >= 0 ? args[baselineIndex + 1] : undefined;
const target = customBaseline === undefined ? baselinePath : resolve(root, customBaseline);

let baseline = { files: {} };
if (!update) {
  try {
    baseline = JSON.parse(readFileSync(target, "utf8"));
  } catch {
    console.error("FAIL 无法读取文件行数基线 " + relative(root, target) + "；先运行 --update 生成");
    process.exit(2);
  }
}

const files = [];
for (const dir of ROOTS) files.push(...walk(join(root, dir)));

const violations = [];
for (const file of files) {
  const lines = countLines(file);
  const limit = IS_TEST.test(file) ? LIMIT_TEST : LIMIT_SOURCE;
  if (lines <= limit) continue;
  violations.push({ path: relative(root, file).split("\\").join("/"), lines, limit });
}
violations.sort((a, b) => b.lines - a.lines);

if (update) {
  const payload = {
    note: "行数棘轮基线：只允许下降。shrink 表示当前低于基线、可 --update 收紧。",
    sourceLimit: LIMIT_SOURCE,
    testLimit: LIMIT_TEST,
    files: Object.fromEntries(violations.map((v) => [v.path, v.lines])),
  };
  writeFileSync(target, JSON.stringify(payload, null, 2) + "\n", "utf8");
  console.log("PASS 已写入基线 " + relative(root, target) + "（" + violations.length + " 个存量超限文件）");
  process.exit(0);
}

const failures = [];
const shrink = [];
for (const v of violations) {
  const previous = baseline.files[v.path];
  if (previous === undefined) failures.push("新增超限 " + v.path + "：" + v.lines + " 行 > " + v.limit);
  else if (v.lines > previous) failures.push("行数反弹 " + v.path + "：" + v.lines + " > 基线 " + previous);
  else if (v.lines < previous) shrink.push(v.path + "：" + previous + " -> " + v.lines);
}
const resolved = Object.keys(baseline.files).filter((p) => !violations.some((v) => v.path === p));
for (const p of resolved) shrink.push(p + "：已达标，可从基线移除");

if (failures.length > 0) {
  for (const f of failures) console.error("FAIL " + f);
  console.error("共 " + failures.length + " 项。基线 " + relative(root, target) + " 只允许下降，不允许新增或反弹。");
  process.exit(1);
}
for (const s of shrink) console.log("INFO 可收紧 " + s);
console.log("PASS check-file-size：存量 " + violations.length + " 个超限文件与基线一致，无新增、无反弹");
