import {
  MODELS_DEV_MODELS,
  CANONICAL_META,
  FREE_VARIANT_ALIASES,
  LISTED_BARE_IDS,
  type ModelMeta,
} from "./models-dev.generated";

export interface ModelOption {
  readonly value: string;
  readonly name: string;
  readonly context: string;
  readonly price: string;
  readonly effort: readonly string[];
  readonly reasoning: boolean;
  readonly vision: boolean;
  readonly group: string;
}

const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function normalizeEffort(effort: readonly string[] | undefined): readonly string[] {
  if (effort === undefined || effort.length === 0) return [];
  return [...effort].sort((a, b) => {
    const ai = EFFORT_ORDER.indexOf(a as (typeof EFFORT_ORDER)[number]);
    const bi = EFFORT_ORDER.indexOf(b as (typeof EFFORT_ORDER)[number]);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

const bareOf = (id: string): string => id.slice(id.lastIndexOf("/") + 1);

function sameModel(id: string): string {
  let key = id.trim().toLowerCase();
  const slash = key.lastIndexOf("/");
  if (slash >= 0) key = key.slice(slash + 1);
  key = key.replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  key = key.replace(/(\d)[.p](\d)/g, "$1-$2");
  key = key.replace(/[-@]?\d{8}$/, "").replace(/-+$/g, "");
  return key;
}

const SAME_SPELLINGS: ReadonlyMap<string, string> = (() => {
  const counts = new Map<string, Map<string, number>>();
  for (const meta of Object.values(MODELS_DEV_MODELS)) {
    const key = sameModel(meta.id);
    if (key.length === 0) continue;
    if (!counts.has(key)) counts.set(key, new Map());
    const bySpell = counts.get(key)!;
    bySpell.set(meta.id, (bySpell.get(meta.id) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const [key, bySpell] of counts) {
    if (bySpell.size !== 1) continue;
    out.set(key, [...bySpell.keys()][0]!);
  }
  return out;
})();

const CANONICAL_SAME: ReadonlyMap<string, string> = (() => {
  const out = new Map<string, string>();
  for (const key of Object.keys(CANONICAL_META)) {
    const norm = sameModel(key);
    if (norm.length > 0 && !out.has(norm)) out.set(norm, key);
  }
  return out;
})();

function lookupMeta(id: string): ModelMeta | undefined {
  const bare = bareOf(id);
  const freeVariant = FREE_VARIANT_ALIASES[bare];
  if (freeVariant !== undefined) {
    return { ...freeVariant, cost: { input: 0, output: 0 } };
  }
  const canonical = CANONICAL_META[id] ?? CANONICAL_META[bare];
  const exact = MODELS_DEV_MODELS[bare] ?? MODELS_DEV_MODELS[id];
  const makerPrefix = exact?.canonical?.includes("/") ? exact.canonical.split("/")[0] : undefined;
  if (exact !== undefined && (makerPrefix === undefined || makerPrefix === exact.provider)) {
    return exact;
  }
  if (canonical !== undefined) return canonical;
  const canonSameKey = CANONICAL_SAME.get(sameModel(id));
  if (canonSameKey !== undefined) return CANONICAL_META[canonSameKey];
  if (exact !== undefined) return exact;
  if (LISTED_BARE_IDS.has(bare)) return undefined;
  const same = sameModel(id);
  const spelling = SAME_SPELLINGS.get(same);
  return spelling === undefined ? undefined : MODELS_DEV_MODELS[spelling];
}

function formatTokens(tokens: number): string {
  if (tokens <= 0) return "-";
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : `${tokens}`;
}

function formatPrice(meta: ModelMeta): string {
  if (meta.cost === undefined) return "-";
  const { input, output } = meta.cost;
  if (input === 0 && output === 0) return "free";
  return `$${input}/${output}`;
}

export function decorateModels(liveIds: readonly string[]): readonly ModelOption[] {
  return liveIds.map((id) => {
    const meta = lookupMeta(id);
    if (meta === undefined) {
      return {
        value: id,
        name: bareOf(id),
        context: "-",
        price: "-",
        effort: [],
        reasoning: false,
        vision: false,
        group: "Custom",
      };
    }
    return {
      value: id,
      name: bareOf(id),
      context: formatTokens(meta.context),
      price: formatPrice(meta),
      effort: normalizeEffort(meta.effort),
      reasoning: meta.reasoning === true,
      vision: meta.input?.includes("image") === true,
      group: meta.provider,
    };
  });
}
