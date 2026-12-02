import { constants as fsConstants, fstatSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExpectedStat, FileStatSnapshot } from "./backend";
export function isInside(absolute: string, base: string): boolean {
  const rel = relative(base, absolute);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** realpath 校验：词法边界 + 实际目标边界，识别 junction/symlink 越界。 */
export function confinedPath(path: string, allowed: readonly string[]): string {
  const absolute = resolve(path);
  if (!allowed.some((directory) => isInside(absolute, resolve(directory)))) {
    throw new Error(`TOOL_CONFINEMENT_VIOLATION: ${path} is outside allowed directories`);
  }
  let realTarget: string;
  try {
    realTarget = realpathSync(absolute);
  } catch {
    let ancestor = absolute;
    const missing: string[] = [];
    for (;;) {
      try {
        const ancestorReal = realpathSync(ancestor);
        realTarget = join(ancestorReal, ...missing.reverse());
        break;
      } catch {
        const next = dirname(ancestor);
        if (next === ancestor) return absolute;
        missing.push(ancestor.slice(next.length + sep.length));
        ancestor = next;
      }
    }
  }
  if (!allowed.some((directory) => isInside(realTarget, realpathSync(resolve(directory))))) {
    throw new Error(`TOOL_CONFINEMENT_VIOLATION: ${path} resolves outside allowed directories`);
  }
  return realTarget;
}

export function snapshot(stat: ReturnType<typeof fstatSync>): FileStatSnapshot {
  return {
    dev: Number(stat.dev),
    ino: Number(stat.ino),
    size: Number(stat.size),
    mtimeMs: Number(stat.mtimeMs),
    mode: Number(stat.mode),
    isFile: stat.isFile(),
    isDirectory: stat.isDirectory(),
    isSymbolicLink: stat.isSymbolicLink(),
  };
}

export function sameSnapshot(left: FileStatSnapshot, right: FileStatSnapshot): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.mode === right.mode &&
    left.isFile === right.isFile
  );
}

export function matchesExpected(actual: FileStatSnapshot, expected: ExpectedStat | undefined): boolean {
  if (expected === undefined) return true;
  if (expected.dev !== undefined && expected.dev !== actual.dev) return false;
  if (expected.ino !== undefined && expected.ino !== actual.ino) return false;
  if (expected.size !== undefined && expected.size !== actual.size) return false;
  if (expected.mtimeMs !== undefined && expected.mtimeMs !== actual.mtimeMs) return false;
  return true;
}

export function safeFlags(extra: number): number {
  let flags = extra;
  const O = (fsConstants as unknown as { O?: Record<string, number | undefined> }).O ?? {};
  if (typeof O.NOFOLLOW === "number") flags |= O.NOFOLLOW;
  if (typeof O.NONBLOCK === "number") flags |= O.NONBLOCK;
  return flags;
}

export function assertNofollow(original: string, target: string): void {
  try {
    const lstat = lstatSync(original);
    if (lstat.isSymbolicLink()) {
      throw new Error("NOFOLLOW_VIOLATION: symbolic link/reparse point is not allowed");
    }
    const targetStat = lstatSync(target);
    if (targetStat.dev !== lstat.dev || targetStat.ino !== lstat.ino) {
      throw new Error("NOFOLLOW_VIOLATION: path target changed during open");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("NOFOLLOW")) throw error;
    // lstat 失败交给后续 open/fstat 处理。
  }
}

export function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let cursor = 0;
  for (;;) {
    const index = text.indexOf(needle, cursor);
    if (index < 0) break;
    count += 1;
    cursor = index + needle.length;
  }
  return count;
}

export function replaceAll(text: string, from: string, to: string): string {
  return text.split(from).join(to);
}
