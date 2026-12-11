import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(here, "../src/providers/catalog.source.json");
const outPath = resolve(here, "../src/providers/catalog.generated.ts");
const source = JSON.parse(readFileSync(sourcePath, "utf8"));

const output = `export const CATALOG_VERSION = ${JSON.stringify(source.version)} as const;

export interface Model {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly contextWindow: number;
  readonly maxOutput: number;
  readonly input: readonly string[];
  readonly api: string;
}

export interface ProviderInfo {
  readonly id: string;
  readonly name: string;
  readonly defaultBaseUrl: string;
  readonly api: string;
}

export const PROVIDERS: readonly ProviderInfo[] = ${JSON.stringify(source.providers, null, 2)} as const;

export const MODELS: readonly Model[] = ${JSON.stringify(source.models, null, 2)} as const;
`;

writeFileSync(outPath, output, "utf8");
console.log(`generated ${outPath} (${source.models.length} models, ${source.providers.length} providers)`);
