import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { builtinParsers, parseResource, type ParseResult, type ParserPlugin } from "./parser";
import type { TrustGate } from "./trust";

export type ResourceType = "skill" | "prompt" | "theme" | "agents" | "schema";
export type ResourceScope = "agent" | "project";

const RESOURCE_LAYOUT: Readonly<Record<ResourceType, { dir: string; ext: string; recursive: boolean }>> = {
  skill: { dir: "skills", ext: "SKILL.md", recursive: true },
  prompt: { dir: "prompts", ext: ".md", recursive: false },
  theme: { dir: "themes", ext: ".json", recursive: false },
  agents: { dir: "agents", ext: "AGENTS.md", recursive: true },
  schema: { dir: "schema", ext: ".json", recursive: false },
};

export const RESOURCE_TYPES: readonly ResourceType[] = Object.freeze([
  "skill",
  "prompt",
  "theme",
  "agents",
  "schema",
]);

export interface ResourceEntry {
  readonly id: string;
  readonly type: ResourceType;
  readonly scope: ResourceScope;
  readonly content: string;
  readonly root: string;
  readonly relativePath: string;
  readonly parse?: ParseResult;
  readonly embedded?: boolean;
}

export interface ResourceManifest {
  readonly entries: readonly ResourceEntry[];
  readonly generation: number;
}

export interface ResourceRegistry {
  discover(): ResourceManifest;
  refresh(): ResourceManifest;
  load(id: string): ResourceEntry;
}

export interface ResourceRegistryOptions {
  readonly agentRoot: string;
  readonly projectRoot?: string;
  readonly trust?: TrustGate;
  readonly embedded?: readonly ResourceEntry[];
  readonly parsers?: readonly ParserPlugin[];
}

function walk(dir: string, recursive: boolean): string[] {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) out.push(...walk(full, true));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function matches(name: string, ext: string): boolean {
  return ext.startsWith(".") ? name.endsWith(ext) : name === ext;
}

function scanRoot(root: string, scope: ResourceScope): ResourceEntry[] {
  const found: ResourceEntry[] = [];
  for (const type of RESOURCE_TYPES) {
    const layout = RESOURCE_LAYOUT[type];
    const base = join(root, layout.dir);
    let stat: import("node:fs").Stats;
    try {
      stat = statSync(base);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    for (const file of walk(base, layout.recursive)) {
      if (!matches(file.split(/[\\/]/).at(-1) ?? "", layout.ext)) continue;
      const relativePath = relative(base, file).split(sep).join("/");
      found.push({
        id: `${scope}:${type}:${relativePath}`,
        type,
        scope,
        content: "",
        root,
        relativePath,
      });
    }
  }
  return found;
}

export function createResourceRegistry(options: ResourceRegistryOptions): ResourceRegistry {
  let manifest: ResourceManifest = { entries: [], generation: 0 };

  function scan(): ResourceManifest {
    const entries = [
      ...(options.embedded ?? []).map((entry) => ({ ...entry, embedded: true as const })),
      ...scanRoot(options.agentRoot, "agent"),
      ...(options.projectRoot === undefined ? [] : scanRoot(options.projectRoot, "project")),
    ];
    manifest = { entries, generation: manifest.generation + 1 };
    return manifest;
  }

  return {
    discover() {
      if (manifest.generation === 0) return scan();
      return manifest;
    },
    refresh() {
      return scan();
    },
    load(id) {
      const entry = manifest.entries.find((item) => item.id === id);
      if (entry === undefined) throw new Error(`RESOURCE_NOT_FOUND: ${id}`);
      if (entry.scope === "project") {
        const trusted = options.trust?.isTrusted(entry.root) ?? false;
        if (!trusted) {
          const error = new Error(`TRUST_REQUIRED: ${entry.root}`) as Error & { code: string };
          error.code = "TRUST_REQUIRED";
          throw error;
        }
      }
      let content = entry.embedded === true ? entry.content : "";
      if (entry.embedded !== true) {
        try {
          content = readFileSync(join(entry.root, RESOURCE_LAYOUT[entry.type].dir, entry.relativePath), "utf8");
        } catch {
          content = "";
        }
      }
      const parsers = options.parsers ?? builtinParsers;
      return { ...entry, content, parse: parseResource(entry, content, parsers) };
    },
  };
}
