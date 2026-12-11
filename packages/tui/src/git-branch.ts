import { readFileSync } from "node:fs";
import { join } from "node:path";

export function detectGitBranch(pwd: string | undefined): string | undefined {
  if (!pwd) return undefined;
  try {
    const head = readFileSync(join(pwd, ".git", "HEAD"), "utf8").trim();
    const match = /^ref: refs\/heads\/(.+)$/.exec(head);
    return match?.[1];
  } catch {
    return undefined;
  }
}
