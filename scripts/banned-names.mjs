// 禁名散文扫描（从 check-agent-conventions 拆出以守文件行数门）：词表只存 SHA-256 哈希。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", ".git", ".handoff", ".worktrees"]);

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

const BANNED_NAME_HASHES = new Map([
  ["4bcd45eceab569fd3ade3200adf5d45e8c2935201bea8a672897c12a808f432b", "scoped-name"],
  ["9dbd16b4b91811f95c9997e398c0b8e6c1c43efb53a262ee41c460d076c9ec76", "bare-name"],
]);

function bannedHashPattern(token) {
  const hash = createHash("sha256").update(token).digest("hex");
  return BANNED_NAME_HASHES.has(hash) ? hash.slice(0, 8) : null;
}

// 禁名散文扫描：词表只存 SHA-256（明文写入即在仓库引入被禁名称），与 supplyChain.forbiddenPackages 同源。
// 存量命中走基线例外且只减不增：例外失效（命中点消失）由检查报错，迫使其同步删除。
export function collectBannedNameViolations(root, baseline = { bannedNameExceptions: [] }) {
  const violations = [];
  const exceptions = new Map((baseline.bannedNameExceptions ?? []).map((entry) => [`${entry.path}#${entry.pattern}`, entry]));
  const usedExceptions = new Set();
  const files = walk(root).filter((file) => /\.(md|ts|tsx|mjs|json)$/.test(file));
  for (const file of files) {
    const rel = toRel(root, file);
    if (rel === "scripts/agent-conventions-baseline.json") continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      for (const match of line.matchAll(/@?[A-Za-z][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)*/g)) {
        const token = match[0];
        const candidates = token.includes("/") ? [token, token.split("/")[0]] : [token];
        for (const candidate of candidates) {
          const pattern = bannedHashPattern(candidate);
          if (!pattern) continue;
          const key = rel + "#" + pattern;
          if (exceptions.has(key)) usedExceptions.add(key);
          else violations.push(rel + ":" + (index + 1) + ": 出现禁名（哈希 " + pattern + "；正文与注释不得提及被禁参考实现名称，存量须登记基线例外）");
          break;
        }
      }
    });
  }
  for (const key of exceptions.keys()) {
    if (!usedExceptions.has(key)) violations.push(key + ": 禁名基线例外已失效（命中点已消失），请从基线删除");
  }
  return violations;
}
