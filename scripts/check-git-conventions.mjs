#!/usr/bin/env bun
// 将 AGENTS.md「提交与 Pull Request」中可机检的部分编码：
// 分支命名、提交类型/格式/正文。过程类规则（暂存方式、--force 禁令、
// 上报确认、回读）无法事后机检，保留在 AGENTS.md 文本中。
import { execFileSync } from "node:child_process";

export const COMMIT_TYPES = Object.freeze([
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
]);

const GENERIC_BRANCH_SUBJECTS = new Set([
  "update",
  "updates",
  "fix",
  "fixes",
  "change",
  "changes",
  "misc",
  "wip",
  "tmp",
  "temp",
  "test",
  "testing",
  "work",
  "dev",
]);

export function validateBranchName(name) {
  const violations = [];
  if (name === "develop" || name === "master" || name === "main") return violations;
  const releaseMatch = /^(release|hotfix)\/(\d+)\.(\d+)\.(\d+)$/.exec(name);
  if (releaseMatch) return violations;
  const featureMatch = /^feature\/(.+)$/.exec(name);
  if (!featureMatch) {
    return [`分支名 ${name} 不符合 Git Flow（develop/master/main/release<X.Y.Z>/hotfix<X.Y.Z>/feature/<语义名>）`];
  }
  const subject = featureMatch[1];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(subject)) {
    violations.push(`分支名 ${name} 的语义部分必须为 kebab-case 且至少两段`);
    return violations;
  }
  const segments = subject.split("-");
  if (segments.every((segment) => /^\d+$/.test(segment))) {
    violations.push(`分支名 ${name} 不得为纯编号`);
  }
  if (/^\d{8}$/.test(subject.replaceAll("-", ""))) {
    violations.push(`分支名 ${name} 不得为日期`);
  }
  if (segments.length === 1 && GENERIC_BRANCH_SUBJECTS.has(segments[0])) {
    violations.push(`分支名 ${name} 不得用通用动词或工具名作主体`);
  }
  if (GENERIC_BRANCH_SUBJECTS.has(subject)) {
    violations.push(`分支名 ${name} 不得用通用动词或工具名作主体`);
  }
  return violations;
}

const SUBJECT_PATTERN =
  /^([a-z]+)(?:\(([a-z0-9][a-z0-9-]*(?:,[a-z0-9][a-z0-9-]*)*)\))?(!)?:\s+(.+)$/;

export function validateCommitMessage(subject, body, { isMerge = false } = {}) {
  const violations = [];
  if (isMerge) return violations;
  const match = SUBJECT_PATTERN.exec(subject);
  if (!match) {
    violations.push(`提交标题不符合 <type>(<scope>): <描述> 格式: ${subject}`);
    return violations;
  }
  const [, type, , , description] = match;
  if (!COMMIT_TYPES.includes(type)) {
    violations.push(`提交类型 ${type} 不在允许列表 ${COMMIT_TYPES.join("/")}`);
  }
  if (subject.length > 72) {
    violations.push(`提交标题超过 72 字符: ${subject.length}`);
  }
  if (!description.trim()) violations.push("提交描述不能为空");
  const bodyLines = (body ?? "").split(/\r?\n/);
  const contentLines = bodyLines.filter((line) => line.trim().length > 0);
  if (contentLines.length === 0) {
    violations.push(`非合并提交必须带正文（每行一条 - xxx）: ${subject}`);
  } else {
    for (const line of contentLines) {
      if (line.startsWith("- ") || line.startsWith("BREAKING CHANGE")) continue;
      violations.push(`提交正文必须仅用 - xxx 逐条列出: ${line}`);
    }
  }
  return violations;
}

function git(args, root) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

export function collectGitConventionViolations(root = process.cwd()) {
  const violations = [];
  const notes = [];
  let branch = null;
  try {
    branch = git(["symbolic-ref", "--short", "HEAD"], root);
  } catch {
    notes.push("当前为分离 HEAD，跳过分支名检查");
  }
  if (branch) violations.push(...validateBranchName(branch));

  let base = null;
  for (const candidate of ["origin/develop", "origin/master", "develop"]) {
    try {
      git(["rev-parse", "--verify", candidate], root);
      base = candidate;
      break;
    } catch {
      // 依次尝试下一种基线
    }
  }
  if (!base) {
    notes.push("未找到基线引用（origin/develop|origin/master|develop），跳过提交格式检查");
  } else {
    let range = null;
    try {
      const mergeBase = git(["merge-base", base, "HEAD"], root);
      if (mergeBase) range = `${mergeBase}..HEAD`;
    } catch {
      range = null;
    }
    if (!range) {
      notes.push(`无法计算 ${base}..HEAD 范围，跳过提交格式检查`);
    } else {
      const log = git(["log", "--format=%H%x00%s%x00%b%x1e", range], root);
      for (const record of log.split("\x1e")) {
        const trimmed = record.replace(/^\n+/, "").trimEnd();
        if (!trimmed) continue;
        const [hash, subject, body] = trimmed.split("\x00");
        let parents = [];
        try {
          parents = git(["rev-list", "--parents", "-n", "1", hash]).split(/\s+/);
        } catch {
          parents = [];
        }
        const isMerge = parents.length > 2 || /^Merge\b/.test(subject ?? "");
        violations.push(...validateCommitMessage(subject ?? "", body ?? "", { isMerge }));
      }
    }
  }
  return { violations, notes };
}

if (import.meta.main) {
  const { violations, notes } = collectGitConventionViolations();
  for (const note of notes) console.log(`NOTE ${note}`);
  if (violations.length > 0) {
    console.error("FAIL check-git-conventions:");
    for (const violation of violations) console.error(`  ${violation}`);
    process.exit(1);
  }
  console.log("PASS check-git-conventions：分支命名与提交格式符合 Git Flow 与类型/正文规范");
}
