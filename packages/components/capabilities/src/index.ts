import type { Disposer } from "@zeta-agent/cordis/types";

export * from "./principal";
export * from "./probe";
export * from "./quota";

export interface Seam<T> {
  readonly ns: string;
  readonly name: string;
  readonly id: symbol;
}

const seams = new Map<symbol, unknown>();

export interface SeamCatalogEntry {
  readonly role: string;
  readonly providers: number;
  readonly consumers: number;
}

const catalog = new Map<symbol, SeamCatalogEntry>();

export function seamCatalog(): SeamCatalogEntry[] {
  return [...catalog.values()];
}
/**
 * T-38 校验门禁：每个已登记 seam 至少 1 provider 与 1 consumer（伪 seam 即失败）。
 * 返回问题列表；空列表表示 catalog 健康。
 */
export function validateSeamCatalog(): readonly string[] {
  const problems: string[] = [];
  for (const [id, entry] of catalog) {
    if (entry.providers < 1) problems.push(`SEAM_NO_PROVIDER: ${String(id.description)}`);
    if (entry.consumers < 1) problems.push(`SEAM_NO_CONSUMER: ${String(id.description)}`);
  }
  return problems;
}

export function createSeam<T>(ns: string, name: string, role = "service"): Seam<T> {
  const seam = { ns, name, id: Symbol(`${ns}:${name}`) };
  catalog.set(seam.id, { role, providers: 0, consumers: 0 });
  return seam;
}

export function provide<T>(seam: Seam<T>, impl: T): Disposer {
  if (seams.has(seam.id)) throw new Error("SEAM_DUPLICATE");
  seams.set(seam.id, impl);
  const entry = catalog.get(seam.id);
  if (entry !== undefined) catalog.set(seam.id, { ...entry, providers: entry.providers + 1 });
  return () => {
    seams.delete(seam.id);
    const current = catalog.get(seam.id);
    if (current !== undefined && current.providers > 0) {
      catalog.set(seam.id, { ...current, providers: current.providers - 1 });
    }
  };
}

/** 可选解析：缺失 provider 返回 undefined，不抛错。 */
export function resolveOptional<T>(seam: Seam<T>): T | undefined;
export function resolveOptional<C, V>(registry: Registry<C, V>): V;
export function resolveOptional(target: Seam<unknown> | Registry<unknown, unknown>): unknown {
  if ("id" in target) {
    const value = seams.get(target.id);
    if (value !== undefined) bumpConsumer(target.id);
    return value;
  }
  return target.compose(target.contributions as never[]);
}

/** T-38：记录一次 consumer 使用（每 seam 计数，用于 catalog 校验）。 */
function bumpConsumer(id: symbol): void {
  const entry = catalog.get(id);
  if (entry !== undefined) catalog.set(id, { ...entry, consumers: entry.consumers + 1 });
}

export function resolve<T>(seam: Seam<T>): T;
export function resolve<C, V>(registry: Registry<C, V>): V;
export function resolve(target: Seam<unknown> | Registry<unknown, unknown>): unknown {
  if ("id" in target) {
    const value = seams.get(target.id);
    if (value === undefined) throw new Error(`SEAM_NOT_PROVIDED: ${target.ns}:${target.name}`);
    bumpConsumer(target.id);
    return value;
  }
  return target.compose(target.contributions as never[]);
}

export class HealthBoard {
  private readonly claims = new Set<string>();

  claim(name: string): Disposer {
    if (this.claims.has(name)) throw new Error("HEALTH_DUPLICATE");
    this.claims.add(name);
    return () => {
      this.claims.delete(name);
    };
  }

  has(name: string): boolean {
    return this.claims.has(name);
  }
}

export function claim(board: HealthBoard, name: string): Disposer {
  return board.claim(name);
}

export function release(disposer: Disposer): void {
  disposer();
}

export interface Registry<C, V> {
  readonly name: string;
  readonly contributions: C[];
  readonly compose: (items: C[]) => V;
  readonly fallback: V;
}

export function defineRegistry<C, V>(
  name: string,
  options: { compose: (items: C[]) => V; fallback?: V }
): Registry<C, V> {
  return {
    name,
    contributions: [],
    compose: options.compose,
    fallback: options.fallback as V,
  };
}

export function contribute<C, V>(registry: Registry<C, V>, value: C): Disposer {
  registry.contributions.push(value);
  return () => {
    const index = registry.contributions.indexOf(value);
    if (index >= 0) registry.contributions.splice(index, 1);
  };
}

export function compose<C, V>(items: C[], fn: (items: C[]) => V): V {
  return fn(items);
}

export interface ScopedBus<T> {
  on(listener: (payload: T) => void, key: string): Disposer;
  emit(payload: T, key: string): void;
}

export function scoped<T>(name: string): ScopedBus<T> {
  void name;
  const listeners = new Map<string, Array<(payload: T) => void>>();
  return {
    on(listener, key) {
      const bucket = listeners.get(key) ?? [];
      bucket.push(listener);
      listeners.set(key, bucket);
      return () => {
        const current = listeners.get(key) ?? [];
        listeners.set(
          key,
          current.filter((item) => item !== listener)
        );
      };
    },
    emit(payload, key) {
      for (const listener of listeners.get(key) ?? []) listener(payload);
    },
  };
}
