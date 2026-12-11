import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteFileSync } from "@zeta-agent/security";
import type { ExperienceEntry, ExperiencePersistence } from "./experience-types";

export function cloneExperienceValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneExperienceValue) as T;
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      copy[key] = cloneExperienceValue(child);
    }
    return copy as T;
  }
  return value;
}

export function createInMemoryExperiencePersistence(): ExperiencePersistence {
  let stored: readonly ExperienceEntry[] | undefined;
  return {
    load: () => stored,
    save: (entries) => {
      stored = cloneExperienceValue(entries) as ExperienceEntry[];
    },
  };
}

export function createFileExperiencePersistence(filePath: string): ExperiencePersistence {
  if (typeof filePath !== "string" || filePath.length === 0) throw new Error("INVALID_EXPERIENCE_PATH");
  const manifestPath = join(dirname(filePath), ".manifest.json");
  return {
    load() {
      if (!existsSync(filePath)) return undefined;
      let parsed: ExperienceEntry[];
      try {
        parsed = JSON.parse(readFileSync(filePath, "utf8")) as ExperienceEntry[];
      } catch (error) {
        throw new Error("EXPERIENCE_CORRUPT: " + (error instanceof Error ? error.message : String(error)));
      }
      if (!Array.isArray(parsed)) throw new Error("EXPERIENCE_CORRUPT: 非数组");
      if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { digest?: string };
        const current = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
        if (typeof manifest.digest === "string" && manifest.digest !== current) {
          throw new Error("EXPERIENCE_MANIFEST_MISMATCH: 证据文件已被改写");
        }
      }
      return parsed;
    },
    save(entries) {
      const content = JSON.stringify(entries);
      atomicWriteFileSync(filePath, content);
      atomicWriteFileSync(
        manifestPath,
        JSON.stringify({ digest: createHash("sha256").update(content).digest("hex"), count: entries.length })
      );
    },
  };
}
