import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY_REL = "docs/desgin/architecture/fact-registry.md";

function walk(dir, output = []) {
  if (!existsSync(dir)) return output;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, output);
    else output.push(path);
  }
  return output;
}

export function verifyFactRegistry(root = ROOT) {
  const text = readFileSync(join(root, REGISTRY_REL), "utf8");
  const files = walk(join(root, "packages")).concat(walk(join(root, "scripts")), walk(join(root, "apps")));
  const baseNames = new Set(files.map((path) => path.split(/[\\/]/).at(-1) ?? ""));
  const rows = text.split("\n").filter((line) => /^\| P(?:[1-9]|10)\s/.test(line));
  const problems = [];
  for (let i = 1; i <= 10; i += 1) {
    const row = rows.find((line) => line.startsWith(`| P${i} `));
    if (row === undefined) {
      problems.push(`P${i} 行缺失`);
      continue;
    }
    const refs = [...row.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
    const impl = refs.find((ref) => /^(packages|scripts|apps)\//.test(ref) && existsSync(join(root, ref)));
    const verify = refs.find(
      (ref) => /\.spec\.[cm]?[jt]sx?$/.test(ref) && baseNames.has(ref.split(/[\\/]/).at(-1) ?? "")
    );
    const script = refs.find((ref) => /^(scripts)\/.*\.mjs$/.test(ref) && existsSync(join(root, ref)));
    if (impl === undefined) problems.push(`P${i} 缺少存在的实现路径`);
    if (verify === undefined && script === undefined) problems.push(`P${i} 缺少测试或检查脚本`);
  }

  const pathRefExists = (ref) => /^(packages|scripts|apps)\//.test(ref) && existsSync(join(root, ref));
  const hasVerifyRef = (refs) =>
    refs.some((ref) => /\.spec\.[cm]?[jt]sx?$/.test(ref) && baseNames.has(ref.split(/[\\/]/).at(-1) ?? "")) ||
    refs.some((ref) => /^scripts\/.*\.mjs$/.test(ref) && existsSync(join(root, ref)));

  // §6 矩阵的非 P 行（汇合性/对象运行时/自演化等）：同样要求实现路径与验证锚点真实存在。
  const section6 = text.split("## 6 交叉验证矩阵")[1]?.split("## 文档关系")[0] ?? "";
  const extraRows = section6
    .split("\n")
    .filter((line) => line.startsWith("| ") && !/^\| P\d+\s/.test(line) && !line.includes("---") && !line.startsWith("| 设计决策"));
  for (const row of extraRows) {
    const refs = [...row.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
    const label = row.split("|")[1]?.trim() ?? row.slice(0, 30);
    if (!refs.some(pathRefExists)) problems.push(`§6 行「${label}」缺少存在的实现路径`);
    if (!hasVerifyRef(refs)) problems.push(`§6 行「${label}」缺少测试或检查脚本`);
  }

  // §2 事实登记表：来源级别必须为一级/二级/三级；带路径前缀的反引号引用必须真实存在。
  const section2 = text.split("## 2 事实登记表")[1]?.split("## 6 ")[0] ?? "";
  const factRows = section2
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.includes("---") && !line.startsWith("| 设计事实"));
  for (const row of factRows) {
    const cells = row.split("|");
    const fact = cells[1]?.trim() ?? "?";
    const level = cells[3]?.trim() ?? "";
    if (!["一级", "二级", "三级"].includes(level)) {
      problems.push(`§2 行「${fact}」来源级别必须为一级/二级/三级，实际 ${level}`);
    }
    for (const ref of [...row.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "")) {
      if (/^(packages|scripts|apps)\//.test(ref) && !existsSync(join(root, ref))) {
        problems.push(`§2 行「${fact}」引用路径不存在 ${ref}`);
      }
    }
  }

  return {
    ok: problems.length === 0,
    detail:
      problems.length === 0
        ? "P1-P10、§6 额外行与 §2 事实表均指向存在的实现/文档且来源级别合法"
        : problems.join(" | "),
  };
}

if (import.meta.main) {
  const result = verifyFactRegistry();
  console.log(`${result.ok ? "PASS" : "FAIL"} fact-registry: ${result.detail}`);
  process.exit(result.ok ? 0 : 1);
}
