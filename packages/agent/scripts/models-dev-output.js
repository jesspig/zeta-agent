// 模型目录生成文件的发射逻辑：只存唯一元数据表，别名映射由索引派生。
// MODELS_DEV_MODELS 按裸 id、CANONICAL_META 按全 id 与裸 id 双键、
// FREE_VARIANT_ALIASES 按裸 id 指向官方元数据；三者在上游快照中大量重复序列化同一对象，
// 这里按 JSON 值去重后只写一份，加载时用索引还原三份映射，键与值与直存格式逐项一致。

function buildIndexMaps(models, canonicalMeta, freeVariantAliases) {
  const uniqueMetas = [];
  const indexByValue = new Map();
  const indexFor = (meta) => {
    const key = JSON.stringify(meta);
    const existing = indexByValue.get(key);
    if (existing !== undefined) return existing;
    const index = uniqueMetas.length;
    uniqueMetas.push(meta);
    indexByValue.set(key, index);
    return index;
  };
  const toIndex = (map) => {
    const index = new Map();
    for (const [id, meta] of Object.entries(map)) index.set(id, indexFor(meta));
    return Object.fromEntries(index);
  };
  return {
    uniqueMetas,
    modelsIndex: toIndex(models),
    canonicalIndex: toIndex(canonicalMeta),
    freeVariantIndex: toIndex(freeVariantAliases),
  };
}

export function buildModelsDevOutput({ models, canonicalMeta, freeVariantAliases, listedBareIds }) {
  const { uniqueMetas, modelsIndex, canonicalIndex, freeVariantIndex } = buildIndexMaps(
    models,
    canonicalMeta,
    freeVariantAliases,
  );
  return `// 生成文件：唯一元数据表 + 索引派生映射（由 scripts/generate-models-dev.mjs 生成，勿手改）。
export interface ModelMeta {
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

const UNIQUE_METAS: readonly ModelMeta[] = ${JSON.stringify(uniqueMetas, null, 2)};

const MODELS_DEV_INDEX: Readonly<Record<string, number>> = ${JSON.stringify(modelsIndex, null, 2)};

const CANONICAL_INDEX: Readonly<Record<string, number>> = ${JSON.stringify(canonicalIndex, null, 2)};

const FREE_VARIANT_INDEX: Readonly<Record<string, number>> = ${JSON.stringify(freeVariantIndex, null, 2)};

function fromIndex(index: Readonly<Record<string, number>>): Readonly<Record<string, ModelMeta>> {
  return Object.fromEntries(Object.entries(index).map(([key, i]) => [key, UNIQUE_METAS[i]!]));
}

export const MODELS_DEV_MODELS: Readonly<Record<string, ModelMeta>> = fromIndex(MODELS_DEV_INDEX);

export const LISTED_BARE_IDS: ReadonlySet<string> = new Set(${JSON.stringify([...listedBareIds])});

export const CANONICAL_META: Readonly<Record<string, ModelMeta>> = fromIndex(CANONICAL_INDEX);

export const FREE_VARIANT_ALIASES: Readonly<Record<string, ModelMeta>> = fromIndex(FREE_VARIANT_INDEX);
`;
}
