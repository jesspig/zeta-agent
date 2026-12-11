import type { CoeffectKey, Component, Disposer, Effect, FiberContext, LifecycleState, OperationSet } from "./types";

export interface KeyOptions<T> {
  readonly operations?: OperationSet<T>;
  readonly commutative?: boolean;
}

export interface ComponentSpec<
  P,
  D extends CoeffectKey<any>[] = CoeffectKey<any>[],
  R extends CoeffectKey<any>[] = CoeffectKey<any>[]
> {
  readonly name: string;
  readonly version?: string;
  readonly inject?: D;
  readonly provide?: R;
  readonly accepts?: Record<string, string>;
  readonly apply: (ctx: FiberContext, config: P) => Effect | Promise<Effect>;
}

export interface Registry<C, V> {
  readonly name: string;
  readonly version?: number;
  readonly realm?: symbol;
  readonly contributions: C[];
  readonly compose: (items: C[]) => V;
  readonly fallback: V;
  readonly errors: readonly unknown[];
  watch(listener: (registry: Registry<C, V>) => void): Disposer;
}

export interface RegistryOptions<C, V> {
  readonly version?: number;
  readonly realm?: symbol;
  readonly compose: (items: C[]) => V;
  readonly fallback?: V;
  readonly compare?: (left: C, right: C) => number;
}

export interface ContextFiber {
  readonly uid: string;
  readonly state: LifecycleState;
  readonly ready: Promise<void>;
  update<P>(config?: P): Promise<void>;
  remove(): Promise<void>;
  readonly revision: number;
}

export interface Context extends FiberContext {
  readonly uid: string;
  readonly realm: symbol;
  use<P>(component: Component<P>, config?: P): ContextFiber;
  on(name: string, listener: (payload: unknown) => void): Disposer;
  emit(name: string, payload?: unknown): void;
  notify(keys?: readonly CoeffectKey<any>[]): Promise<void>;
  readonly dispose: Disposer;
  readonly proxy: <T extends object>() => T;
}
