import type { EffectHost } from "./effect";
import type { Fiber } from "./fiber-instance";
import type { CoeffectKey, Effect, EffectObserver, Impl, View } from "./types";

export const PROVIDER_DUPLICATE = "PROVIDER_DUPLICATE";

export const DEFAULT_GUARD_TIMEOUT_MS = 200;

export interface FiberSystemOptions {
  readonly observer?: EffectObserver;
  readonly guardTimeoutMs?: number;
}

export interface GuardTimeoutDiagnostic {
  readonly uid: string;
  readonly waitedMs: number;
  readonly dependents: readonly string[];
}

export function key<T = unknown>(name: string): CoeffectKey<T> {
  return { namespace: "@zeta-agent/cordis", name, symbol: Symbol(name) } as CoeffectKey<T>;
}

export interface FiberSpec {
  readonly uid: string;
  readonly inject: readonly CoeffectKey<any>[];
  readonly provide: readonly CoeffectKey<any>[];
  readonly config?: unknown;
  readonly realm?: symbol;
  readonly parent?: Fiber;
  readonly values?: ReadonlyMap<symbol, unknown>;
  readonly checks?: ReadonlyMap<symbol, () => boolean>;
  readonly autoProvide?: boolean;
  readonly apply?: (ctx: EffectHost, config?: unknown) => Effect | Promise<Effect>;
}

export interface ProviderBinding {
  readonly key: CoeffectKey<any>;
  readonly realm: symbol;
  readonly provider: Fiber;
  readonly impl: Impl;
  readonly rootImpl: Impl;
  available: boolean;
  released: boolean;
}

export function flattenErrors(error: unknown): unknown[] {
  return error instanceof AggregateError ? error.errors.flatMap(flattenErrors) : [error];
}

export function sameView(left: View | null, right: View | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.size !== right.size) return false;
  for (const [name, impl] of left) {
    if (right.get(name) !== impl) return false;
  }
  return true;
}
