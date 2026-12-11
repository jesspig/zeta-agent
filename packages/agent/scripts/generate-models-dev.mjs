import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pickCanonicalMakerEntry } from "./canonical-selection.js";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, "../src/providers/models-dev.generated.ts");
const url = process.env.MODELS_DEV_URL ?? "https://models.dev/api.json";

const response = await fetch(url, { headers: { "User-Agent": "zeta-agent-catalog-builder" } });
if (!response.ok) throw new Error(`models.dev HTTP ${response.status}`);
const raw = await response.json();

const bareOf = (id) => id.slice(id.lastIndexOf("/") + 1);

const labIds = new Set();
for (const provider of Object.values(raw)) {
  for (const model of Object.values(provider?.models ?? {})) {
    const canonical = model?.canonical_model_id;
    if (typeof canonical === "string" && canonical.includes("/")) labIds.add(canonical.split("/")[0]);
  }
}

const listedBare = new Set();
for (const provider of Object.values(raw)) {
  for (const mid of Object.keys(provider?.models ?? {})) listedBare.add(bareOf(mid));
}

function metaOf(mid, model, lab) {
  const bare = bareOf(mid);
  const cost = model.cost;
  return {
    id: `${lab}/${bare}`,
    name: model.name ?? bare,
    provider: lab,
    ...(model.family !== undefined ? { family: model.family } : {}),
    ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
    ...(model.tool_call !== undefined ? { toolCall: model.tool_call } : {}),
    ...(model.modalities?.input !== undefined ? { input: model.modalities.input } : {}),
    ...(model.modalities?.output !== undefined ? { output: model.modalities.output } : {}),
    context: model.limit?.input ?? model.limit?.context ?? 0,
    maxOutput: model.limit?.output ?? 0,
    ...(cost !== undefined
      ? { cost: { input: cost.input ?? 0, output: cost.output ?? 0, ...(cost.cache_read !== undefined ? { cacheRead: cost.cache_read } : {}) } }
      : {}),
    ...(model.knowledge !== undefined ? { knowledge: model.knowledge } : {}),
    ...(model.release_date !== undefined ? { released: model.release_date } : {}),
    ...(() => {
      const effortOption = (model.reasoning_options ?? []).find((option) => option?.type === "effort");
      const values = effortOption?.values;
      return Array.isArray(values) && values.length > 0 ? { effort: values } : {};
    })(),
    ...(typeof model.canonical_model_id === "string" && model.canonical_model_id.length > 0 ? { canonical: model.canonical_model_id } : {}),
  };
}

const models = {};
const isSelfCanonical = (lab, bare, model) =>
  typeof model.canonical_model_id === "string" && bareOf(model.canonical_model_id) === bare && model.canonical_model_id === `${lab}/${bare}`;
for (const id of labIds) {
  const provider = raw[id];
  if (provider === undefined || provider === null) continue;
  for (const [mid, model] of Object.entries(provider.models ?? {})) {
    if (model === undefined || model === null) continue;
    const bare = bareOf(mid);
    const existing = models[bare];
    if (existing === undefined || (!isSelfCanonical(id, bare, existing) && isSelfCanonical(id, bare, model))) {
      models[bare] = metaOf(mid, model, id);
    }
  }
}

const canonicalVotes = new Map();
for (const [providerId, provider] of Object.entries(raw)) {
  for (const [modelKey, model] of Object.entries(provider?.models ?? {})) {
    const c = model?.canonical_model_id;
    if (typeof c !== "string" || c.length === 0) continue;
    if (!canonicalVotes.has(c)) canonicalVotes.set(c, []);
    canonicalVotes.get(c).push({ model, providerId, modelKey });
  }
}
const canonicalMeta = {};
for (const [canonical, entries] of canonicalVotes) {
  const canonBare = bareOf(canonical);
  const makerPrefix = canonical.split("/")[0];
  const maker = pickCanonicalMakerEntry(entries, canonical, makerPrefix, bareOf);
  if (maker !== undefined) {
    const official = metaOf(canonical, maker.model, makerPrefix);
    canonicalMeta[canonical] = official;
    canonicalMeta[canonBare] = official;
    continue;
  }
  const byPrice = new Map();
  for (const e of entries) {
    const key = JSON.stringify(e.model.cost ?? null);
    byPrice.set(key, (byPrice.get(key) ?? 0) + 1);
  }
  const top = [...byPrice.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top !== undefined) {
    const chosen = entries.find((e) => JSON.stringify(e.model.cost ?? null) === top[0]);
    if (chosen !== undefined) {
      const official = metaOf(canonical, chosen.model, chosen.providerId);
      canonicalMeta[canonical] = official;
      canonicalMeta[canonBare] = official;
    }
  }
}

const freeVariantAliases = {};
for (const [providerId, provider] of Object.entries(raw)) {
  for (const [mid, model] of Object.entries(provider?.models ?? {})) {
    const cost = model?.cost;
    const isFree = cost !== undefined && (cost.input ?? 0) === 0 && (cost.output ?? 0) === 0;
    const canonical = model?.canonical_model_id;
    if (!isFree || typeof canonical !== "string" || canonical.length === 0) continue;
    const official = canonicalMeta[canonical];
    if (official === undefined) continue;
    const bare = bareOf(mid);
    if (!/(?:^|[-_ :])free(?:[:]|$)/i.test(mid)) continue;
    if (freeVariantAliases[bare] === undefined) freeVariantAliases[bare] = official;
  }
}

const output = `export interface ModelMeta {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly family?: string;
  readonly reasoning?: boolean;
  readonly toolCall?: boolean;
  readonly input?: readonly string[];
  readonly output?: readonly string[];
  readonly context: number;
  readonly maxOutput: number;
  readonly cost?: { readonly input: number; readonly output: number; readonly cacheRead?: number };
  readonly knowledge?: string;
  readonly released?: string;
  readonly effort?: readonly string[];
  readonly canonical?: string;
}

export const MODELS_DEV_MODELS: Readonly<Record<string, ModelMeta>> = ${JSON.stringify(models, null, 2)} as const;

export const LISTED_BARE_IDS: ReadonlySet<string> = new Set(${JSON.stringify([...listedBare])});

export const CANONICAL_META: Readonly<Record<string, ModelMeta>> = ${JSON.stringify(canonicalMeta, null, 2)} as const;

export const FREE_VARIANT_ALIASES: Readonly<Record<string, ModelMeta>> = ${JSON.stringify(freeVariantAliases, null, 2)} as const;
`;

writeFileSync(outPath, output, "utf8");
console.log(`generated ${outPath} (${labIds.size} labs, ${Object.keys(models).length} bare models, ${Object.keys(canonicalMeta).length} canonical entries)`);
