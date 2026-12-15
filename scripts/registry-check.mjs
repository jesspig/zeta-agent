// 注册表一致性检查（从 check-agent-conventions 拆出以守文件行数门）：章节覆盖、文档-登记双向核对。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

function toRel(root, file) {
  return relative(root, file).split(sep).join("/");
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

export function collectRegistryViolations(root) {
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
  const registeredSources = new Set();
  for (const entry of entries) {
    if (!entry.id || seenIds.has(entry.id)) violations.push(`注册表条目 id 缺失或重复: ${String(entry.id)}`);
    seenIds.add(entry.id);
    if (entry.agentsSection) coveredSections.add(entry.agentsSection);
    if (entry.source) registeredSources.add(entry.source);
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
  // 文档-登记双向核对：docs/desgin 下每份 md 必须有处置条目，条目指向的文档必须存在。
  const docsRoot = join(root, "docs/desgin");
  for (const file of walk(docsRoot).filter((entry) => entry.endsWith(".md"))) {
    const rel = toRel(root, file);
    if (!registeredSources.has(rel)) {
      violations.push(`${rel}: 未登记处置（须在 scripts/agent-text-registry.json 补条目）`);
    }
  }
  for (const source of registeredSources) {
    if (!existsSync(join(root, source))) {
      violations.push(`${source}: 注册表条目指向不存在的文档`);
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
    for (const section of coveredSections) {
      if (!headings.includes(section)) {
        violations.push(`注册表章节不存在于 AGENTS.md: ${section}`);
      }
    }
  }
  return violations;
}

