#!/usr/bin/env bun
// 结构门：零调用导出棘轮。
// 判据：非测试源文件里 export 的符号，若在全仓库除「定义文件」与「纯 barrel 文件」外零引用，
// 且所在文件不在公开面内，则视为零调用导出。基线 scripts/dead-export-baseline.json 记录存量，只允许减少。
// 公开面：package.json 的 exports/main/bin 入口，以及从入口经 export * 可达的文件；其中的导出属对外接口。
// 说明：动态 import、字符串反射引用无法静态识别；已知例外在 export-allowlist.json 登记。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
const baselinePath = join(root, "scripts", "dead-export-baseline.json");
const allowlistPath = join(root, "scripts", "export-allowlist.json");
const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", ".git", ".handoff", ".worktrees"]);
const EXT = /\.(ts|tsx|mjs|js)$/;
const IS_TEST = /\.(spec|test)\.(ts|tsx|mjs|js)$/;
const IS_GENERATED = /\.generated\.(ts|tsx|mjs|js)$/;

function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (entry.isDirectory()) { if (SKIP_DIRS.has(entry.name)) continue; walk(join(dir, entry.name), out); }
    else if (entry.isFile()) {
      const full = join(dir, entry.name);
      if (!EXT.test(entry.name) || IS_GENERATED.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

const update = args.includes("--update");
const baselineIndex = args.indexOf("--baseline");
const customBaseline = baselineIndex >= 0 ? args[baselineIndex + 1] : undefined;
const target = customBaseline === undefined ? baselinePath : resolve(root, customBaseline);

let allowlist = { symbols: {} };
try { allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")); } catch { /* 无白名单则视为空 */ }
const allowed = new Set(Object.keys(allowlist.symbols ?? {}));

const sources = walk(join(root, "packages")).concat(walk(join(root, "apps")), walk(join(root, "scripts")));
const files = sources.filter((f) => !IS_TEST.test(f));
const contents = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));

// 公开面判定：package.json 的 exports/main/bin 入口，以及从入口经 export * 可达的文件。
// 这些文件里的导出即使仓库内无人按名引用，也是对外接口，不能按「零调用」删除。
const workspacePackages = new Map();
function manifestPaths() {
  const found = [];
  function scan(dir) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((entry) => entry.isFile() && entry.name === "package.json")) found.push(join(dir, "package.json"));
    for (const entry of entries) {
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) scan(join(dir, entry.name));
    }
  }
  scan(join(root, "packages"));
  scan(join(root, "apps"));
  return found;
}
function registerPackage(manifestPath) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); } catch { return; }
  if (typeof manifest.name !== "string") return;
  const dir = dirname(manifestPath);
  const exportTargets = new Map();
  const exported = typeof manifest.exports === "object" && manifest.exports !== null ? manifest.exports : {};
  for (const [subpath, value] of Object.entries(exported)) {
    if (typeof value === "string" && EXT.test(value)) exportTargets.set(subpath, resolve(dir, value));
  }
  const entries = [...exportTargets.values()];
  if (typeof manifest.main === "string" && EXT.test(manifest.main)) entries.push(resolve(dir, manifest.main));
  if (typeof manifest.bin === "string" && EXT.test(manifest.bin)) entries.push(resolve(dir, manifest.bin));
  if (typeof manifest.bin === "object" && manifest.bin !== null) {
    for (const value of Object.values(manifest.bin)) {
      if (typeof value === "string" && EXT.test(value)) entries.push(resolve(dir, value));
    }
  }
  workspacePackages.set(manifest.name, { dir, exportTargets, entries });
}
for (const manifestPath of manifestPaths()) registerPackage(manifestPath);
registerPackage(join(root, "package.json"));

function resolveTarget(fromFile, specifier) {
  if (specifier.startsWith(".")) {
    const base = resolve(dirname(fromFile), specifier);
    for (const suffix of ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"]) {
      const candidate = base + suffix;
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return undefined;
  }
  const packageName = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
  const manifest = workspacePackages.get(packageName);
  if (manifest === undefined) return undefined;
  const subpath = specifier.slice(packageName.length);
  if (subpath === "") return manifest.exportTargets.get(".") ?? manifest.entries[0];
  return manifest.exportTargets.get("." + subpath);
}

// 从 package 入口沿 export * 求可达集；只沿 re-export 走，普通 import 不算公开。
const EXPORT_STAR_RE = /\bexport\s+\*\s+from\s+["']([^"']+)["']/g;
const publicFiles = new Set();
const pending = [...workspacePackages.values()].flatMap((manifest) => manifest.entries);
while (pending.length > 0) {
  const file = pending.pop();
  if (file === undefined || publicFiles.has(file)) continue;
  publicFiles.add(file);
  const text = contents.get(file) ?? (existsSync(file) ? readFileSync(file, "utf8") : "");
  for (const match of text.matchAll(EXPORT_STAR_RE)) {
    const next = resolveTarget(file, match[1]);
    if (next !== undefined) pending.push(next);
  }
}

const EXPORT_RE = /^\s*export\s+(?:async\s+)?(?:function|const|let|class|interface|type)\s+([A-Za-z_$][\w$]*)/gm;
const REEXPORT_RE = /^\s*export\s*\{([^}]*)\}/gm;

function isBarrel(text) {
  const lines = text.split("\n").filter((l) => l.trim().length > 0 && !l.trim().startsWith("//") && !l.trim().startsWith("/*") && !l.trim().startsWith("*"));
  if (lines.length === 0) return false;
  const exportish = lines.filter((l) => /^\s*(export|\}|\{|\w+\s*,|from\s|type\s)/.test(l) || /^\s*export/.test(l));
  return exportish.length / lines.length >= 0.8;
}

const declared = [];
for (const [file, text] of contents) {
  if (isBarrel(text)) continue;
  for (const match of text.matchAll(EXPORT_RE)) declared.push({ file, name: match[1] });
  for (const match of text.matchAll(REEXPORT_RE)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().replace(/\s+as\s+.*$/, "");
      if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.push({ file, name });
    }
  }
}

const dead = [];
for (const { file, name } of declared) {
  if (publicFiles.has(file)) continue;
  if (allowed.has(name)) continue;
  const pattern = new RegExp("\\b" + name.replace(/[$]/g, "\\$") + "\\b");
  let referenced = false;
  for (const [other, text] of contents) {
    if (other === file) continue;
    if (pattern.test(text)) { referenced = true; break; }
  }
  if (!referenced) dead.push({ file: relative(root, file).split("\\").join("/"), name });
}
dead.sort((a, b) => (a.file === b.file ? a.name.localeCompare(b.name) : a.file.localeCompare(b.file)));

const key = (item) => item.file + "#" + item.name;
let baseline = { symbols: {} };
if (!update) {
  try { baseline = JSON.parse(readFileSync(target, "utf8")); } catch {
    console.error("FAIL 无法读取零调用导出基线 " + relative(root, target) + "；先运行 --update 生成");
    process.exit(2);
  }
}

if (update) {
  const payload = {
    note: "零调用导出棘轮基线：只允许减少。删除或接线后请 --update 收紧。",
    symbols: Object.fromEntries(dead.map((d) => [key(d), d.file])),
  };
  writeFileSync(target, JSON.stringify(payload, null, 2) + "\n", "utf8");
  console.log("PASS 已写入基线 " + relative(root, target) + "（" + dead.length + " 个存量零调用导出）");
  process.exit(0);
}

const known = new Set(Object.keys(baseline.symbols ?? {}));
const fresh = dead.filter((d) => !known.has(key(d)));
const cleared = [...known].filter((k) => !dead.some((d) => key(d) === k));

if (fresh.length > 0) {
  for (const item of fresh) console.error("FAIL 新增零调用导出 " + key(item));
  console.error("共 " + fresh.length + " 项。基线只允许减少；接线或删除后重跑 --update。");
  process.exit(1);
}
for (const item of cleared) console.log("INFO 可收紧 " + item);
console.log("PASS check-dead-exports：存量 " + dead.length + " 个零调用导出与基线一致，无新增");
