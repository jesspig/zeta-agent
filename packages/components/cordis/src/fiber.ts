import type { CoeffectKey, EffectObserver, Impl, View } from "./types";
import { Fiber } from "./fiber-instance";
import {
  DEFAULT_GUARD_TIMEOUT_MS,
  PROVIDER_DUPLICATE,
  sameView,
  type FiberSpec,
  type FiberSystemOptions,
  type GuardTimeoutDiagnostic,
  type ProviderBinding,
} from "./fiber-types";

export { PROVIDER_DUPLICATE, DEFAULT_GUARD_TIMEOUT_MS, key } from "./fiber-types";
export type { FiberSystemOptions, GuardTimeoutDiagnostic, FiberSpec, ProviderBinding } from "./fiber-types";
export { Fiber } from "./fiber-instance";

export class FiberSystem {
  readonly fibers = new Map<string, Fiber>();
  readonly defaultRealm = Symbol("cordis:default-realm");
  private readonly bindings = new Map<symbol, Map<symbol, ProviderBinding>>();
  private readonly latestBindings = new Map<symbol, Map<symbol, ProviderBinding>>();
  private readonly revisions = new Map<symbol, Map<symbol, number>>();
  private readonly subscribers = new Map<symbol, Map<symbol, Set<Fiber>>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly failures: unknown[] = [];
  readonly diagnostics: GuardTimeoutDiagnostic[] = [];
  readonly guardTimeoutMs: number;

  constructor(readonly observer?: EffectObserver, options: FiberSystemOptions = {}) {
    this.guardTimeoutMs = options.guardTimeoutMs ?? DEFAULT_GUARD_TIMEOUT_MS;
  }

  /** guard 有界超时：记录结构化诊断并显式记错，交由 drain 汇总上报。 */
  recordGuardTimeout(diagnostic: GuardTimeoutDiagnostic, error: Error): void {
    this.diagnostics.push(diagnostic);
    this.failures.push(error);
  }

  create(spec: FiberSpec): Fiber {
    const fiber = new Fiber(this, spec);
    this.fibers.set(spec.uid, fiber);
    this.subscribe(fiber);
    return fiber;
  }

  claim(
    key: CoeffectKey<any>,
    realm: symbol,
    value: unknown,
    provider: Fiber,
    check?: () => boolean,
    consult?: (metadata: unknown) => boolean
  ): ProviderBinding {
    const realmBindings = this.bindings.get(realm) ?? new Map<symbol, ProviderBinding>();
    const previous = realmBindings.get(key.symbol);
    if (previous && !previous.released) {
      throw new Error(`${PROVIDER_DUPLICATE}: ${key.symbol.description ?? key.name}@${realm.toString()}`);
    }
    const binding = {} as ProviderBinding;
    const realmRevisions = this.revisions.get(realm) ?? new Map<symbol, number>();
    const generation = (realmRevisions.get(key.symbol) ?? 0) + 1;
    realmRevisions.set(key.symbol, generation);
    this.revisions.set(realm, realmRevisions);
    const impl: Impl = {
      uid: provider.uid,
      value,
      dependents: provider.committedDependents,
      isolate: realm,
      generation,
      check: () => binding.available && (check?.() ?? true),
      ...(consult ? { consult } : {}),
    };
    const rootImpl: Impl = {
      ...impl,
      check: () =>
        !binding.released &&
        (provider.state.kind === "ACTIVE" || provider.state.kind === "LOADING") &&
        (check?.() ?? true),
    };
    Object.assign(binding, { key, realm, provider, impl, rootImpl, available: true, released: false });
    realmBindings.set(key.symbol, binding);
    this.bindings.set(realm, realmBindings);
    const latest = this.latestBindings.get(realm) ?? new Map<symbol, ProviderBinding>();
    latest.set(key.symbol, binding);
    this.latestBindings.set(realm, latest);
    if (provider.state.kind !== "LOADING") this.notify([key], realm);
    return binding;
  }

  release(binding: ProviderBinding): void {
    if (binding.released) return;
    binding.released = true;
    const realmBindings = this.bindings.get(binding.realm);
    if (realmBindings?.get(binding.key.symbol) === binding) realmBindings.delete(binding.key.symbol);
    if (binding.provider.state.kind !== "LOADING" && !binding.provider.updating) {
      this.notify([binding.key], binding.realm);
    }
  }

  committedFor(key: CoeffectKey<any>, realm: symbol): Impl | undefined {
    return this.latestBindings.get(realm)?.get(key.symbol)?.rootImpl;
  }

  /** 可观察的按 realm/键绑定序号；同值重新 provide 也会递增。 */
  revisionOf(key: CoeffectKey<any>, realm: symbol): number {
    return this.revisions.get(realm)?.get(key.symbol) ?? 0;
  }

  forget(key: CoeffectKey<any>, realm: symbol): void {
    this.latestBindings.get(realm)?.delete(key.symbol);
  }

  /**
   * 回收一个 realm 的 provider/订阅登记。fiber 的卸载由 fiber.remove 负责，
   * 这里只清掉 realm 索引，使 realm churn 不残留可解析的 binding。
   */
  disposeRealm(realm: symbol): void {
    this.bindings.delete(realm);
    this.latestBindings.delete(realm);
    this.revisions.delete(realm);
    this.subscribers.delete(realm);
  }

  activeBinding(key: CoeffectKey<any>, realm: symbol): ProviderBinding | undefined {
    const binding = this.bindings.get(realm)?.get(key.symbol);
    if (!binding || binding.released || binding.provider.state.kind !== "ACTIVE") return undefined;
    if (binding.impl.check && !binding.impl.check()) return undefined;
    return binding;
  }

  bindingForImpl(key: CoeffectKey<any>, realm: symbol, impl: Impl): ProviderBinding | undefined {
    const active = this.bindings.get(realm)?.get(key.symbol);
    if (active?.impl === impl) return active;
    const latest = this.latestBindings.get(realm)?.get(key.symbol);
    return latest?.impl === impl ? latest : undefined;
  }

  viewFor(names: readonly CoeffectKey<any>[], realm = this.defaultRealm, exceptUid = ""): View | null {
    const view: View = new Map();
    for (const name of names) {
      const binding = this.activeBinding(name, realm);
      if (!binding || binding.provider.uid === exceptUid) return null;
      view.set(name, binding.impl);
    }
    return view;
  }

  providerOf(name: CoeffectKey<any>, exceptUid: string, realm = this.defaultRealm): Fiber | undefined {
    const provider = this.activeBinding(name, realm)?.provider;
    return provider?.uid === exceptUid ? undefined : provider;
  }

  notify(keys?: readonly CoeffectKey<any>[], realm?: symbol): void {
    const wanted = keys === undefined ? undefined : new Set(keys.map((item) => item.symbol));
    for (const [subscriberRealm, byKey] of this.subscribers) {
      if (realm !== undefined && subscriberRealm !== realm) continue;
      const targets = new Set<Fiber>();
      for (const [symbol, fibers] of byKey) {
        if (wanted && !wanted.has(symbol)) continue;
        for (const fiber of fibers) targets.add(fiber);
      }
      for (const fiber of targets) this.track(fiber.refresh());
    }
  }

  track(promise: Promise<void>): void {
    this.pending.add(promise);
    void promise.then(
      () => this.pending.delete(promise),
      (error) => {
        this.pending.delete(promise);
        this.failures.push(error);
      }
    );
  }

  async drain(timeoutMs = 1000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const unsettled = [...this.fibers.values()]
          .filter((fiber) => fiber.state.kind === "LOADING" || fiber.state.kind === "UNLOADING")
          .map((fiber) => `${fiber.uid}:${fiber.state.kind}`)
          .join(",");
        reject(new Error(`FIBER_DRAIN_TIMEOUT: ${unsettled || "unknown pending transition"}`));
      }, timeoutMs);
    });
    try {
      while (this.pending.size > 0) {
        if (Date.now() >= deadline) throw new Error(`FIBER_DRAIN_TIMEOUT: ${[...this.fibers.keys()].join(",")}`);
        await Promise.race([
          Promise.all([...this.pending].map((promise) => promise.catch(() => undefined))),
          timeout,
        ]);
      }
      if (this.failures.length > 0) {
        const failures = this.failures.splice(0);
        throw new AggregateError(failures, "fiber transition teardown 失败");
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private subscribe(fiber: Fiber): void {
    const byKey = this.subscribers.get(fiber.realm) ?? new Map<symbol, Set<Fiber>>();
    for (const key of fiber.spec.inject) {
      const fibers = byKey.get(key.symbol) ?? new Set<Fiber>();
      fibers.add(fiber);
      byKey.set(key.symbol, fibers);
    }
    this.subscribers.set(fiber.realm, byKey);
  }

  unsubscribe(fiber: Fiber): void {
    const byKey = this.subscribers.get(fiber.realm);
    if (!byKey) return;
    for (const fibers of byKey.values()) fibers.delete(fiber);
    if ([...byKey.values()].every((fibers) => fibers.size === 0)) this.subscribers.delete(fiber.realm);
  }
}
