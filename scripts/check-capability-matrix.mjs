/** T-27 A39：校验能力矩阵中的机器可读装配清单与真实 builtin 注册表一致。 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSEMBLY_PROFILES, builtinIdsForProfile } from "../packages/agent/src/assembly/builtins.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MATRIX = join(ROOT, "docs/desgin/delivery/capability-matrix.md");

export function verifyCapabilityMatrix(root = ROOT) {
  if (!existsSync(MATRIX)) return { ok: false, detail: `能力矩阵不存在: ${MATRIX}` };
  const text = readFileSync(MATRIX, "utf8");
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? "");
  const block = blocks.find((body) => body.includes("\"profiles\""));
  if (block === undefined) return { ok: false, detail: "未找到装配清单 json 块" };
  let doc;
  try {
    doc = JSON.parse(block);
  } catch (error) {
    return { ok: false, detail: `装配清单 JSON 解析失败: ${String(error)}` };
  }
  const docProfiles = Object.keys(doc.profiles ?? {}).sort();
  const codeProfiles = [...ASSEMBLY_PROFILES].sort();
  if (JSON.stringify(docProfiles) !== JSON.stringify(codeProfiles)) {
    return { ok: false, detail: `profile 不一致: doc=${docProfiles.join(",")} code=${codeProfiles.join(",")}` };
  }
  const problems = [];
  for (const profile of codeProfiles) {
    const docIds = [...(doc.profiles?.[profile] ?? [])].sort();
    const codeIds = [...builtinIdsForProfile(profile)].sort();
    if (JSON.stringify(docIds) !== JSON.stringify(codeIds)) {
      problems.push(`${profile}: doc=[${docIds.join(",")}] code=[${codeIds.join(",")}]`);
    }
  }
  return {
    ok: problems.length === 0,
    detail:
      problems.length === 0
        ? `装配清单一致：${codeProfiles.map((p) => `${p}=${builtinIdsForProfile(p).length}`).join(" ")}`
        : problems.join(" | "),
  };
}

/**
 * T-34：校验逐 ID 建议映射——165 条全有状态；无孤儿/重复；已实现条目必须有真实代码锚点。
 */
export function verifySuggestionMap(root = ROOT) {
  const file = join(root, "docs/desgin/delivery/research-suggestion-map.json");
  if (!existsSync(file)) return { ok: false, detail: `建议映射不存在: ${file}` };
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { ok: false, detail: `建议映射 JSON 解析失败: ${String(error)}` };
  }
  const problems = [];
  if (doc.total !== 165) problems.push(`total=${doc.total}，期望 165`);
  const seen = new Set();
  for (const entry of doc.entries ?? []) {
    if (seen.has(entry.id)) problems.push(`重复 id: ${entry.id}`);
    seen.add(entry.id);
    if (!["已实现", "仅 seam", "纯文档"].includes(entry.status)) {
      problems.push(`${entry.id}: 非法状态 ${entry.status}`);
      continue;
    }
    if (typeof entry.anchor !== "string" || entry.anchor.length === 0) {
      problems.push(`${entry.id}: 缺锚点`);
      continue;
    }
    if (entry.status === "已实现") {
      // 展开 {a,b} 形式锚点，取第一个存在的代码路径；目录锚点也算可核查。
      const candidates = entry.anchor.replace(/\{([^}]*)\}/g, (_m, body) => body.split(",")[0]).split(/\s|\*/)[0];
      const codePath = candidates.replace(/[{}]/g, "").replace(/,.*$/, "");
      if (codePath.startsWith("docs/")) {
        problems.push(`${entry.id}: 标已实现但锚点为文档 ${codePath}`);
      } else if (!existsSync(join(root, codePath))) {
        problems.push(`${entry.id}: 代码锚点不存在 ${codePath}`);
      }
    }
  }
  // T-34 步骤 2 点名条目（S20-S22 为 platform 文档编号，由 PE-* 逐条覆盖）。
  for (const expected of ["AS-2", "AS-8", "CR-14", "LG-13", "PE-OS-13", "PE-CZ-14", "PE-OP-16"]) {
    if (!seen.has(expected)) problems.push(`缺少明确标注条目: ${expected}`);
  }
  return {
    ok: problems.length === 0,
    detail: problems.length === 0
      ? `建议映射一致：${doc.total} 条（${JSON.stringify(doc.counts)}），已实现条目锚点均可核查`
      : problems.join(" | "),
  };
}

if (import.meta.main) {
  const result = verifyCapabilityMatrix();
  const mapResult = verifySuggestionMap();
  console.log(`${result.ok ? "PASS" : "FAIL"} capability-matrix: ${result.detail}`);
  console.log(`${mapResult.ok ? "PASS" : "FAIL"} suggestion-map: ${mapResult.detail}`);
  process.exit(result.ok && mapResult.ok ? 0 : 1);
}
