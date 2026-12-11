import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { FileCandidate, FileSearchFn } from "@zeta-agent/tui";

const SKIP_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  ".turbo",
  ".worktrees",
  "reports",
  "coverage",
  "target",
  ".handoff",
]);

const MAX_DEPTH = 6;
const MAX_RESULTS = 24;

async function readIgnoredNames(root: string): Promise<ReadonlySet<string>> {
  try {
    const raw = await readFile(path.join(root, ".gitignore"), "utf8");
    const names = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
      const cleaned = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
      if (cleaned.includes("*") || cleaned.includes("/")) continue;
      names.add(cleaned);
    }
    return names;
  } catch {
    return new Set();
  }
}

async function collect(
  root: string,
  ignored: ReadonlySet<string>,
): Promise<readonly FileCandidate[]> {
  const out: FileCandidate[] = [];
  const walk = async (relative: string, depth: number): Promise<void> => {
    const absolute = relative === "" ? root : path.join(root, relative);
    let entries;
    try {
      entries = await readdir(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_NAMES.has(entry.name) || ignored.has(entry.name)) continue;
      const rel = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        out.push({ path: rel, kind: "directory" });
        if (depth < MAX_DEPTH) await walk(rel, depth + 1);
      } else if (entry.isFile()) {
        out.push({ path: rel, kind: "file" });
      }
    }
  };
  await walk("", 0);
  return out;
}

function scorePath(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  let score = 0;
  let index = 0;
  for (const char of q) {
    const found = c.indexOf(char, index);
    if (found === -1) return -1;
    score += found === index ? 3 : 1;
    index = found + 1;
  }
  if (c.startsWith(q)) score += 5;
  if (c.split("/").at(-1)?.startsWith(q) === true) score += 4;
  return score;
}

export function createFileSearch(root: string): FileSearchFn {
  let cache: Promise<readonly FileCandidate[]> | undefined;
  const all = async () => {
    cache ??= (async () => collect(root, await readIgnoredNames(root)))();
    return cache;
  };
  return async (query: string) => {
    const candidates = await all();
    if (query.length === 0) return candidates.slice(0, MAX_RESULTS);
    return candidates
      .map((candidate) => ({ candidate, score: scorePath(query, candidate.path) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.candidate.path.localeCompare(b.candidate.path))
      .slice(0, MAX_RESULTS)
      .map((entry) => entry.candidate);
  };
}
