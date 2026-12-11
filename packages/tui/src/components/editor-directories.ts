import { readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * 目录补全的默认来源：按查询的最后一段前缀列出子目录。
 * 查询可含相对路径段（src/ut），返回相对路径。
 */
export async function searchDirectories(cwd: string, query: string): Promise<readonly string[]> {
  const normalized = query.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  const basePart = slash >= 0 ? normalized.slice(0, slash) : "";
  const prefix = (slash >= 0 ? normalized.slice(slash + 1) : normalized).toLowerCase();
  const target = basePart.length > 0 ? join(cwd, basePart) : cwd;
  let entries;
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.toLowerCase().startsWith(prefix))
    .map((entry) => (basePart.length > 0 ? `${basePart}/${entry.name}` : entry.name))
    .sort((a, b) => a.localeCompare(b));
}
