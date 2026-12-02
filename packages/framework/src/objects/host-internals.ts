import type { Context, ContextFiber } from "../context";
import type { AdmissionContext, ObjectPrincipal } from "./admission";
import type { Contract } from "./contract";
import type { Facet, FacetHost, FacetSelf, ObjectFactory, ServeOptions } from "./facet";
import { createReference, type Reference, type ReferenceSnapshot, type ReferenceState } from "./reference";
import { classifyObjectError, createObjectTelemetry, ObjectTimeoutError, type ObjectEvent, type ObjectTelemetry } from "./telemetry";
import { createContext } from "../context";
import type { HostOptions } from "./host-types";

// 对象宿主的内部结构与共享运行时；对外 API 仍由 host.ts 入口提供。
export interface ProviderDef<T> {
  readonly contract: Contract<any, any>;
  readonly factory: ObjectFactory<any, T>;
  readonly options: ServeOptions<any>;
  readonly facetName: string;
  readonly codeKey: string;
}

interface Lease<T> {
  released: boolean;
  reference: Reference<T>;
}

export interface Attempt<T> {
  readonly generation: number;
  readonly contract: Contract<any, any>;
  readonly params: unknown;
  readonly provider: ProviderDef<T>;
  readonly callContext: AdmissionContext;
  readonly ready: Promise<void>;
  state: ReferenceState;
  value: T | undefined;
  error?: unknown;
  reason?: string;
  readonly leases: Set<Lease<T>>;
  readonly stateListeners: Set<() => void>;
  readonly depListeners: Set<() => void>;
  retired: boolean;
  disposed: boolean;
  fiber?: ContextFiber;
  resolveReady: () => void;
}

export interface Instance {
  readonly key: string;
  readonly contract: Contract<any, any>;
  readonly params: unknown;
  current: Attempt<any>;
  readonly retired: Set<Attempt<any>>;
  gate: Promise<void> | null;
  releaseGate: (() => void) | null;
}

export interface InternalConfig<T> {
  readonly params: unknown;
  readonly callContext: AdmissionContext;
  readonly attempt: Attempt<T>;
}

function stableKey(contract: Contract<any, any>, params: unknown): string {
  const encode = (value: unknown): string => {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(encode).join(",")}]`;
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${encode(record[key])}`)
      .join(",")}}`;
  };
  return `${contract.name}@${contract.version}:${encode(params)}`;
}

export function baseContext(options: HostOptions, principal?: ObjectPrincipal): AdmissionContext {
  const owner = principal ?? options.principal;
  return owner === undefined ? {} : { principal: owner };
}

export function mergeContext(base: AdmissionContext, call?: AdmissionContext): AdmissionContext {
  if (call === undefined) return base;
  return {
    ...base,
    ...call,
    ...(base.principal === undefined ? {} : { principal: call.principal ?? base.principal }),
  };
}

export interface HostRuntime {
  readonly options: HostOptions;
  readonly context: Context;
  readonly telemetry: ObjectTelemetry;
  readonly drainMs: number;
  readonly ownContext: boolean;
  readonly closed: boolean;
  markClosed(): void;
  readonly generation: { value: number };
  readonly providers: Map<string, ProviderDef<any>>;
  readonly instances: Map<string, Instance>;
  readonly liveListeners: Map<string, Set<() => void>>;
  readonly factoryIds: WeakMap<object, number>;
  readonly factorySeed: { value: number };
  emit(event: Omit<ObjectEvent, "ts">): void;
  errorEvent(kind: ObjectEvent["kind"], error: unknown, contract?: Contract<any, any>, generation?: number, realm?: symbol): void;
  setState<T>(attempt: Attempt<T>, next: ReferenceState, extra?: { error?: unknown; reason?: string }): void;
  snapshot<T>(attempt: Attempt<T>): ReferenceSnapshot<T>;
  synthetic<T>(state: ReferenceState, contract: Contract<any, any> | undefined, generation: number, extra?: { error?: unknown; reason?: string }): Attempt<T>;
  isLive(contract: Contract<any, any>): boolean;
  disposeAttempt<T>(attempt: Attempt<T>): void;
  maybeDispose<T>(attempt: Attempt<T>): void;
  bind<T>(attempt: Attempt<T>, owner: "get" | "hold"): Reference<T>;
  waitGate(instance: Instance, timeoutMs: number): Promise<void>;
  deferredGate(instance: Instance): { release(): void };
  factoryRef(factory: object): string;
  instanceKey(contract: Contract<any, any>, params: unknown): string;
}

export function createRuntime(options: HostOptions): HostRuntime {
  const context = options.context ?? createContext({ realm: options.realm });
  const telemetry = options.telemetry ?? createObjectTelemetry();
  const drainMs = options.reloadDrainTimeoutMs ?? 5000;
  const ownContext = options.context === undefined;

  const providers = new Map<string, ProviderDef<any>>();
  const instances = new Map<string, Instance>();
  /**
   * 实例身份绑定 realm/principal/space：即使 host 被误用为共享实例，
   * 不同 realm 也不会命中同一 instance key。缺省走显式 anonymous 标记。
   */
  const realmLabel = options.realm?.description ?? (options.realm === undefined ? "anonymous" : options.realm.toString());
  const hostIdentity =
    options.principal === undefined
      ? `anonymous:${realmLabel}`
      : `${options.principal.spaceId}:${options.principal.userId}:${realmLabel}`;
  const instanceKey = (contract: Contract<any, any>, params: unknown): string =>
    `${hostIdentity}|${stableKey(contract, params)}`;
  /** contract fingerprint → 依赖转 live 时唤醒 park 的监听器。 */
  const liveListeners = new Map<string, Set<() => void>>();
  let closed = false;
  const generation = { value: 0 };

  function emit(event: Omit<ObjectEvent, "ts">): void {
    const full: ObjectEvent = { ts: Date.now(), ...event };
    telemetry.emit(full);
  }

  function errorEvent(
    kind: ObjectEvent["kind"],
    error: unknown,
    contract?: Contract<any, any>,
    generation?: number,
    realm?: symbol
  ): void {
    const event: Omit<ObjectEvent, "ts"> = {
      kind: "error",
      errorClass: classifyObjectError(error),
      detail: `${kind}:${contract?.name ?? ""}:${error instanceof Error ? error.message : String(error)}`,
      ...(contract === undefined ? {} : { contract: contract.name }),
      ...(generation === undefined ? {} : { generation }),
      ...(realm === undefined ? {} : { realm: realm.toString() }),
    };
    emit(event);
    options.onError?.(error, { ts: Date.now(), ...event });
  }

  function setState<T>(attempt: Attempt<T>, next: ReferenceState, extra?: { error?: unknown; reason?: string }): void {
    if (attempt.state === next && extra === undefined) return;
    attempt.state = next;
    if (extra?.error !== undefined) attempt.error = extra.error;
    if (extra?.reason !== undefined) attempt.reason = extra.reason;
    attempt.resolveReady();
    if (next === "live" && attempt.contract !== undefined) {
      for (const listener of [...(liveListeners.get(attempt.contract.fingerprint) ?? [])]) listener();
    }
    for (const listener of [...attempt.stateListeners]) listener();
  }

  function snapshot<T>(attempt: Attempt<T>): ReferenceSnapshot<T> {
    return {
      state: attempt.state,
      value: attempt.state === "live" || attempt.state === "loading" ? attempt.value : undefined,
      ...(attempt.error === undefined ? {} : { error: attempt.error }),
      ...(attempt.reason === undefined ? {} : { reason: attempt.reason }),
      generation: attempt.generation,
    };
  }

  function synthetic<T>(
    state: ReferenceState,
    contract: Contract<any, any> | undefined,
    generation: number,
    extra?: { error?: unknown; reason?: string }
  ): Attempt<T> {
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const attempt: Attempt<T> = {
      generation,
      contract: contract as Contract<any, any>,
      params: undefined,
      provider: undefined as unknown as ProviderDef<T>,
      callContext: {},
      ready,
      state,
      value: undefined,
      ...(extra?.error === undefined ? {} : { error: extra.error }),
      ...(extra?.reason === undefined ? {} : { reason: extra.reason }),
      leases: new Set(),
      stateListeners: new Set(),
      depListeners: new Set(),
      retired: false,
      disposed: false,
      resolveReady,
    };
    resolveReady();
    return attempt;
  }

  function isLive(contract: Contract<any, any>): boolean {
    for (const instance of instances.values()) {
      if (instance.current.contract.fingerprint !== contract.fingerprint) continue;
      if (instance.current.state === "live") return true;
    }
    return false;
  }

  function disposeAttempt<T>(attempt: Attempt<T>): void {
    if (attempt.disposed) return;
    attempt.disposed = true;
    if (attempt.fiber !== undefined) void attempt.fiber.remove();
    setState(attempt, "ended");
  }

  function maybeDispose<T>(attempt: Attempt<T>): void {
    if (attempt.retired && attempt.leases.size === 0 && attempt.fiber !== undefined) {
      disposeAttempt(attempt);
    }
  }

  function bind<T>(attempt: Attempt<T>, owner: "get" | "hold"): Reference<T> {
    const lease: Lease<T> = { released: false, reference: undefined as unknown as Reference<T> };
    const reference = createReference<T>({
      snapshot: () =>
        lease.released
          ? { state: "ended" as const, value: undefined, generation: attempt.generation }
          : snapshot(attempt),
      ready: attempt.ready,
      get released() {
        return lease.released;
      },
      release() {
        if (lease.released) return;
        lease.released = true;
        attempt.leases.delete(lease);
        emit({
          kind: "release",
          ...(attempt.contract === undefined ? {} : { contract: attempt.contract.name }),
          generation: attempt.generation,
        });
        maybeDispose(attempt);
      },
    });
    lease.reference = reference;
    attempt.leases.add(lease);
    emit({
      kind: owner,
      ...(attempt.contract === undefined ? {} : { contract: attempt.contract.name }),
      generation: attempt.generation,
      ...(attempt.callContext.principal === undefined
        ? {}
        : { principal: attempt.callContext.principal.userId, realm: attempt.callContext.principal.realm.toString() }),
    });
    return reference;
  }

  async function waitGate(instance: Instance, timeoutMs: number): Promise<void> {
    const gate = instance.gate;
    if (gate === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ObjectTimeoutError()), timeoutMs);
    });
    try {
      await Promise.race([gate, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  function deferredGate(instance: Instance): { release(): void } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    instance.gate = gate;
    instance.releaseGate = () => {
      release();
      if (instance.gate === gate) {
        instance.gate = null;
        instance.releaseGate = null;
      }
    };
    return { release: instance.releaseGate };
  }

  const factorySeed = { value: 0 };
  const factoryIds = new WeakMap<object, number>();
  function factoryRef(factory: object): string {
    let id = factoryIds.get(factory);
    if (id === undefined) {
      id = ++factorySeed.value;
      factoryIds.set(factory, id);
    }
    return String(id);
  }

  return {
    options,
    context,
    telemetry,
    drainMs,
    ownContext,
    get closed() { return closed; },
    markClosed() { closed = true; },
    generation,
    providers,
    instances,
    liveListeners,
    factoryIds,
    factorySeed,
    emit,
    errorEvent,
    setState,
    snapshot,
    synthetic,
    isLive,
    disposeAttempt,
    maybeDispose,
    bind,
    waitGate,
    deferredGate,
    factoryRef,
    instanceKey,
  };
}
