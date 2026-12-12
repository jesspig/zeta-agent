#!/usr/bin/env bun
// 将 AGENTS.md 中可机检的规范编码为可执行检查；判断类规则保留在文本与
// scripts/agent-text-registry.json 的 retained 条目中。逐条处置见注册表。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", ".git", ".handoff", ".worktrees"]);
const KEBAB_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PACKAGE_NAME = /^@zeta-agent\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;

function toRel(root, file) {
  return relative(root, file).split(sep).join("/");
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function collectPackageManifestViolations(root = ROOT) {
  const violations = [];
  const manifests = walk(join(root, "packages"))
    .concat(walk(join(root, "apps")))
    .filter((file) => file.endsWith("package.json"));
  for (const file of manifests) {
    const rel = toRel(root, file);
    const manifest = readJson(file);
    if (typeof manifest.name !== "string" || !PACKAGE_NAME.test(manifest.name)) {
      violations.push(`${rel}: name 必须为 @zeta-agent/<kebab-case>，实际 ${String(manifest.name)}`);
    }
    if (manifest.name === "@zeta-agent/testing") {
      violations.push(`${rel}: 不得重建独立测试工具包 @zeta-agent/testing`);
    }
    if (manifest.type !== "module") violations.push(`${rel}: type 必须为 module（ESM）`);
    if (manifest.private !== true) violations.push(`${rel}: private 必须为 true`);
    if (manifest.version !== "0.0.0") violations.push(`${rel}: version 必须为 0.0.0，实际 ${String(manifest.version)}`);
    const exportsField = manifest.exports ?? {};
    if (!("." in exportsField)) violations.push(`${rel}: exports 必须含 "."`);
    if (!("./package.json" in exportsField)) violations.push(`${rel}: exports 必须含 "./package.json"`);
    for (const section of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const [dep, range] of Object.entries(manifest[section] ?? {})) {
        if (dep.startsWith("@zeta-agent/") && range !== "workspace:*") {
          violations.push(`${rel}: 内部依赖 ${dep} 必须为 workspace:*，实际 ${String(range)}`);
        }
      }
    }
  }
  const rootManifest = join(root, "package.json");
  if (existsSync(rootManifest)) {
    const manifest = readJson(rootManifest);
    const runtime = manifest.devEngines?.runtime;
    if (runtime?.name !== "bun" || runtime?.version !== "1.4.5" || runtime?.onFail !== "error") {
      violations.push("package.json: devEngines.runtime 必须固定 bun 1.4.5 且 onFail=error");
    }
    if (manifest.packageManager !== "bun@1.4.5") {
      violations.push("package.json: packageManager 必须为 bun@1.4.5");
    }
  }
  return violations;
}

export function collectTsconfigViolations(root = ROOT) {
  const violations = [];
  const basePath = join(root, "tsconfig.base.json");
  if (!existsSync(basePath)) return [`tsconfig.base.json: 文件不存在`];
  const base = readJson(basePath).compilerOptions ?? {};
  for (const flag of ["strict", "verbatimModuleSyntax", "noUncheckedIndexedAccess", "noEmit"]) {
    if (base[flag] !== true) violations.push(`tsconfig.base.json: compilerOptions.${flag} 必须为 true`);
  }
  const rootPath = join(root, "tsconfig.json");
  if (!existsSync(rootPath)) {
    violations.push("tsconfig.json: 文件不存在");
    return violations;
  }
  const rootOptions = readJson(rootPath).compilerOptions ?? {};
  if (rootOptions.jsx !== "preserve") violations.push("tsconfig.json: jsx 必须为 preserve");
  if (rootOptions.jsxImportSource !== "@opentui/solid") {
    violations.push("tsconfig.json: jsxImportSource 必须为 @opentui/solid");
  }
  return violations;
}

export function collectRepoRootViolations(root = ROOT) {
  const violations = [];
  const handoffIgnore = join(root, ".handoff/.gitignore");
  if (!existsSync(handoffIgnore)) {
    violations.push(".handoff/.gitignore: 文件不存在");
  } else {
    const content = readFileSync(handoffIgnore, "utf8");
    if (content.trim() !== "*" || content.trim().includes("\n")) {
      violations.push(".handoff/.gitignore: 必须恒为单行 *");
    }
  }
  const gitignorePath = join(root, ".gitignore");
  if (!existsSync(gitignorePath)) {
    violations.push(".gitignore: 文件不存在");
  } else {
    const lines = readFileSync(gitignorePath, "utf8").split(/\r?\n/).map((line) => line.trim());
    for (const required of ["reports/", "dist/", ".turbo"]) {
      const bare = required.replace(/\/$/, "");
      if (!lines.includes(required) && !lines.includes(bare)) {
        violations.push(`.gitignore: 必须忽略生成物 ${required}`);
      }
    }
  }
  const gitattributesPath = join(root, ".gitattributes");
  if (!existsSync(gitattributesPath)) {
    violations.push(".gitattributes: 文件不存在");
  } else {
    const text = readFileSync(gitattributesPath, "utf8");
    for (const glob of ["assets/prompts/**", "assets/skills/**", "assets/schema/**"]) {
      const line = text.split(/\r?\n/).find((entry) => entry.includes(glob));
      if (!line || !line.includes("text eol=lf")) {
        violations.push(`.gitattributes: ${glob} 必须声明 text eol=lf`);
      }
    }
  }
  const indexPath = join(root, "index.ts");
  if (!existsSync(indexPath)) {
    violations.push("index.ts: 文件不存在");
  } else {
    const text = readFileSync(indexPath, "utf8");
    const exportedNames = [];
    for (const match of text.matchAll(/export\s+(?:declare\s+)?(?:function|const|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) {
      exportedNames.push(match[1]);
    }
    for (const match of text.matchAll(/export\s*\{([^}]*)\}/g)) {
      for (const part of match[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/).at(-1)?.trim();
        if (name) exportedNames.push(name);
      }
    }
    if (exportedNames.length !== 1 || exportedNames[0] !== "main") {
      violations.push(`index.ts: 只能导出 main，实际导出 [${exportedNames.join(", ")}]`);
    }
    if (!/from\s+["']\.\/apps\/zeta-cli\/src\/index(?:\.ts)?["']/.test(text)) {
      violations.push("index.ts: main 必须来自 ./apps/zeta-cli/src/index");
    }
  }
  return violations;
}

const TYPE_DECL = /^\s*export\s+(?:declare\s+)?(?:interface|type|class|enum)\s+([A-Za-z_$][\w$]*)/gm;
const FUNCTION_DECL = /^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm;

export function collectSourceNamingViolations(root = ROOT, baseline = { testSuffixExceptions: [] }) {
  const violations = [];
  const sources = walk(join(root, "packages"))
    .concat(walk(join(root, "apps")))
    .filter((file) => /\.(ts|tsx)$/.test(file) && !file.includes(`${sep}dist${sep}`));
  const oddTestFiles = [];
  for (const file of sources) {
    const rel = toRel(root, file);
    const base = file.split(sep).at(-1) ?? "";
    const stem = base.replace(/\.tsx?$/, "");
    if (!stem.split(".").every((segment) => KEBAB_SEGMENT.test(segment))) {
      violations.push(`${rel}: 文件名必须为 kebab-case（点分段逐段小写连字符）`);
    }
    const isTestFile = /\.(spec|test|test-d)\.tsx?$/.test(base);
    const looksLikeTest = /(?:^|[-.])tests?\.(tsx?)$/.test(base) || base.includes("-test-");
    if (looksLikeTest && !isTestFile && !rel.includes("__fixtures__/")) oddTestFiles.push(rel);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(TYPE_DECL)) {
      if (!PASCAL.test(match[1])) violations.push(`${rel}: 导出类型 ${match[1]} 必须为 PascalCase`);
    }
    // .tsx 中的 PascalCase 导出函数是 JSX 组件，豁免 camelCase；.ts 中不豁免。
    if (base.endsWith(".ts")) {
      for (const match of text.matchAll(FUNCTION_DECL)) {
        if (!/^[a-z]/.test(match[1])) violations.push(`${rel}: 导出函数 ${match[1]} 必须为 camelCase`);
      }
    }
  }
  const baselineSet = new Set(baseline.testSuffixExceptions ?? []);
  for (const rel of oddTestFiles) {
    if (!baselineSet.has(rel)) {
      violations.push(`${rel}: 测试文件必须用 .spec.ts / .test.ts / .test-d.ts 后缀（或登记基线例外）`);
    }
  }
  for (const rel of baselineSet) {
    if (!oddTestFiles.includes(rel)) {
      violations.push(`${rel}: 基线例外已失效（文件已重命名或不存在），请从 agent-conventions-baseline.json 删除`);
    }
  }
  return violations;
}

export function collectCoeffectKeyViolations(root = ROOT) {
  const violations = [];
  const sources = walk(join(root, "packages"))
    .concat(walk(join(root, "apps")))
    .filter((file) => /\.(ts|tsx)$/.test(file));
  const defineKeyCall = /defineKey\s*(?:<[^<>]*>)?\s*\(\s*["']([^"']+)["']/g;
  for (const file of sources) {
    const rel = toRel(root, file);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(defineKeyCall)) {
      if (!match[1].startsWith("@zeta-agent/")) {
        violations.push(`${rel}: coeffect 键 ${match[1]} 必须以 @zeta-agent/ 为前缀`);
      }
    }
  }
  return violations;
}

export function collectDocsIndexViolations(root = ROOT) {
  const violations = [];
  const docsRoot = join(root, "docs/desgin");
  const indexPath = join(docsRoot, "README.md");
  if (!existsSync(indexPath)) return ["docs/desgin/README.md: 文件不存在"];
  const visited = new Set();
  const queue = [indexPath];
  while (queue.length > 0) {
    const current = queue.pop();
    const rel = toRel(root, current);
    if (visited.has(rel)) continue;
    visited.add(rel);
    const text = readFileSync(current, "utf8");
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = match[1].split("#")[0];
      if (!target.endsWith(".md") || /^(https?:|mailto:)/.test(target)) continue;
      const resolved = resolve(dirname(current), target);
      if (resolved.startsWith(docsRoot) && existsSync(resolved)) queue.push(resolved);
    }
  }
  for (const file of walk(docsRoot).filter((entry) => entry.endsWith(".md"))) {
    const rel = toRel(root, file);
    if (!visited.has(rel)) {
      violations.push(`${rel}: 未被 docs/desgin/README.md 索引链可达（孤儿文档）`);
    }
  }
  return violations;
}

export function collectRegistryViolations(root = ROOT) {
  const violations = [];
  const registryPath = join(root, "scripts/agent-text-registry.json");
  if (!existsSync(registryPath)) return ["scripts/agent-text-registry.json: 注册表不存在"];
  let registry;
  try {
    registry = readJson(registryPath);
  } catch (error) {
    return [`scripts/agent-text-registry.json: 解析失败 ${error instanceof Error ? error.message : String(error)}`];
  }
  const entries = registry.entries ?? [];
  if (entries.length === 0) violations.push("scripts/agent-text-registry.json: entries 不能为空");
  const seenIds = new Set();
  const coveredSections = new Set();
  for (const entry of entries) {
    if (!entry.id || seenIds.has(entry.id)) violations.push(`注册表条目 id 缺失或重复: ${String(entry.id)}`);
    seenIds.add(entry.id);
    if (entry.agentsSection) coveredSections.add(entry.agentsSection);
    if (entry.disposition === "enforced" || entry.disposition === "corrected") {
      if (!Array.isArray(entry.enforcedBy) || entry.enforcedBy.length === 0) {
        violations.push(`${entry.id}: enforced 条目必须给出 enforcedBy`);
      }
      for (const target of entry.enforcedBy ?? []) {
        if (!existsSync(join(root, target))) violations.push(`${entry.id}: enforcedBy 路径不存在 ${target}`);
      }
    } else if (entry.disposition === "retained") {
      if (!entry.retainedReason) violations.push(`${entry.id}: retained 条目必须给出 retainedReason`);
    } else if (entry.disposition === "reference") {
      if (!entry.source || !existsSync(join(root, entry.source))) {
        violations.push(`${entry.id}: reference 条目 source 路径不存在 ${String(entry.source)}`);
      }
      if (!entry.note) violations.push(`${entry.id}: reference 条目必须给出 note`);
    } else {
      violations.push(`${entry.id}: disposition 必须为 enforced|corrected|retained|reference，实际 ${String(entry.disposition)}`);
    }
  }
  const agentsPath = join(root, "AGENTS.md");
  if (existsSync(agentsPath)) {
    const headings = readFileSync(agentsPath, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice(3).trim());
    for (const heading of headings) {
      if (!coveredSections.has(heading)) {
        violations.push(`AGENTS.md 章节未登记处置: ${heading}`);
      }
    }
  }
  return violations;
}

const SECRET_PATTERNS = [
  { id: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { id: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { id: "openai-style-key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { id: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
];

export function findSecretViolations(root = ROOT, baseline = { secretExceptions: [] }) {
  const violations = [];
  const exceptions = new Set((baseline.secretExceptions ?? []).map((entry) => `${entry.path}#${entry.pattern}`));
  const files = walk(root).filter((file) => {
    const rel = toRel(root, file);
    if (rel === "bun.lock") return false;
    try {
      return statSync(file).size < 1024 * 1024;
    } catch {
      return false;
    }
  });
  for (const file of files) {
    const rel = toRel(root, file);
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.re.test(line) && !exceptions.has(`${rel}#${pattern.id}`)) {
          violations.push(`${rel}:${index + 1}: 疑似${pattern.id}密钥明文（禁止写入仓库；测试夹具须登记基线例外）`);
        }
      }
    });
  }
  return violations;
}

export function findTrackedGeneratedViolations(trackedFiles) {
  const violations = [];
  for (const file of trackedFiles) {
    if (/^(reports\/|(.*\/)?dist\/|(.*\/)?\.turbo\/)/.test(file)) {
      violations.push(`${file}: 生成物不得提交`);
    }
  }
  if (!trackedFiles.includes("bun.lock")) violations.push("bun.lock: 必须提交");
  return violations;
}

export function collectTrackedFileViolations(root = ROOT) {
  try {
    const out = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
    return findTrackedGeneratedViolations(out.split(/\r?\n/).filter(Boolean));
  } catch {
    return [];
  }
}

// 棘轮下限编码：quality-gates.config.json 与 test-baseline.json 的数字
// 只允许上调；下调须同步修改此处常量与注册表，使放宽可见、可审查。
export const RATCHET_FLOORS = Object.freeze({
  authenticityBaselineMin: Object.freeze({
    files: 325,
    publicApiImports: 99,
    realAsyncFiles: 215,
    parallelFiles: 33,
    faultInjectionFiles: 62,
  }),
  testCategories: Object.freeze({
    unit: 11,
    property: 1,
    contract: 5,
    e2e: 1,
    pty: 3,
    crash: 3,
    sandbox: 3,
    network: 3,
    conformance: 3,
  }),
  testBaselineMin: Object.freeze({ pass: 1707, files: 325 }),
});

export function collectRatchetFloorViolations(root = ROOT, floors = RATCHET_FLOORS) {
  const violations = [];
  const configPath = join(root, "quality-gates.config.json");
  if (!existsSync(configPath)) return ["quality-gates.config.json: 文件不存在"];
  const config = readJson(configPath);
  const baseline = config.authenticity?.baseline ?? {};
  for (const [field, floor] of Object.entries(floors.authenticityBaselineMin)) {
    if (!(baseline[field] >= floor)) {
      violations.push(`quality-gates.config.json: authenticity.baseline.${field} 不得低于棘轮下限 ${floor}，实际 ${String(baseline[field])}`);
    }
  }
  if (baseline.mockOnlyFiles !== 0) violations.push("quality-gates.config.json: authenticity.baseline.mockOnlyFiles 必须为 0");
  if (baseline.emptyAssertionFiles !== 0) violations.push("quality-gates.config.json: authenticity.baseline.emptyAssertionFiles 必须为 0");
  if (!(baseline.fakeTimerFilesMax <= 1)) violations.push("quality-gates.config.json: authenticity.baseline.fakeTimerFilesMax 不得大于 1");
  const categories = config.testCategories ?? {};
  for (const [name, minFiles] of Object.entries(floors.testCategories)) {
    const files = categories[name]?.files;
    if (!Array.isArray(files) || files.length < minFiles) {
      violations.push(`quality-gates.config.json: testCategories.${name} 文件数不得低于 ${minFiles}`);
    }
  }
  for (const name of Object.keys(categories)) {
    if (!(name in floors.testCategories)) violations.push(`quality-gates.config.json: testCategories 出现未登记类别 ${name}`);
  }
  const testBaselinePath = join(root, "scripts/test-baseline.json");
  if (!existsSync(testBaselinePath)) {
    violations.push("scripts/test-baseline.json: 文件不存在");
  } else {
    const testBaseline = readJson(testBaselinePath);
    for (const [field, floor] of Object.entries(floors.testBaselineMin)) {
      if (!(testBaseline[field] >= floor)) {
        violations.push(`scripts/test-baseline.json: ${field} 不得低于棘轮下限 ${floor}，实际 ${String(testBaseline[field])}`);
      }
    }
  }
  return violations;
}

export function collectTextBanViolations(root = ROOT) {
  const violations = [];
  if (existsSync(join(root, "docs/design"))) {
    violations.push("docs/design: 不得存在（设计文档目录恒为 docs/desgin）");
  }
  const targets = walk(join(root, "docs")).filter((file) => file.endsWith(".md"));
  const readme = join(root, "README.md");
  if (existsSync(readme)) targets.push(readme);
  for (const file of targets) {
    const text = readFileSync(file, "utf8");
    if (text.includes("40/40")) {
      violations.push(`${toRel(root, file)}: 不得以历史报告口径宣称 40/40`);
    }
  }
  const tsxFiles = walk(join(root, "packages"))
    .concat(walk(join(root, "apps")))
    .filter((file) => file.endsWith(".tsx"));
  const hyphenTag = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)[\s/>]/g;
  for (const file of tsxFiles) {
    const rel = toRel(root, file);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(hyphenTag)) {
      violations.push(`${rel}: 多词 JSX 内生标签必须用 snake_case（<${match[1]}> 应为下划线形式）`);
    }
  }
  return violations;
}

export function loadBaseline(root = ROOT) {
  const baselinePath = join(root, "scripts/agent-conventions-baseline.json");
  if (!existsSync(baselinePath)) return { testSuffixExceptions: [] };
  return readJson(baselinePath);
}

export function collectAgentConventionViolations(root = ROOT) {
  const baseline = loadBaseline(root);
  return [
    ...collectPackageManifestViolations(root),
    ...collectTsconfigViolations(root),
    ...collectRepoRootViolations(root),
    ...collectSourceNamingViolations(root, baseline),
    ...collectCoeffectKeyViolations(root),
    ...collectDocsIndexViolations(root),
    ...collectRegistryViolations(root),
    ...collectRatchetFloorViolations(root),
    ...collectTextBanViolations(root),
    ...findSecretViolations(root, baseline),
    ...collectTrackedFileViolations(root),
  ];
}

if (import.meta.main) {
  const violations = collectAgentConventionViolations();
  if (violations.length > 0) {
    console.error("FAIL check-agent-conventions:");
    for (const violation of violations) console.error(`  ${violation}`);
    process.exit(1);
  }
  console.log("PASS check-agent-conventions：包清单/tsconfig/仓库根/命名/coeffect 键/文档索引/文本注册表与代码一致");
}
