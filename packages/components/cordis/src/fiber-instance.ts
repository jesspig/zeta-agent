import { createEffectHost, effect, execute, NOOP, toIterator, unloadHost, type EffectHost } from "./effect";
import type { FiberSystem } from "./fiber";
import { flattenErrors, sameView, type FiberSpec, type ProviderBinding } from "./fiber-types";
import type { CoeffectKey, Disposer, Effect, LifecycleState, ProvideOptions, View } from "./types";

export class Fiber {
  state: LifecycleState = { kind: "PENDING" };
  target: View | null = null;
  inertia: Promise<void> | null = null;
  readonly dependents = new Set<Fiber>();
  readonly committedDependents = new Set<string>();
  readonly host: EffectHost;
  readonly realm: symbol;
  readonly children = new Set<Fiber>();
  private readonly provided = new Map<symbol, ProviderBinding>();
  private readonly retiredBindings = new Set<ProviderBinding>();
  private readonly dependencies = new Map<symbol, ProviderBinding>();
  private loaded = false;
  updating = false;
  /** 原地更新次数：replace/配置生效的可观察序号，与 uid 身份无关。 */
  revision = 0;
  private removeRequested = false;
  private removing: Promise<void> | null = null;

  get uid(): string {
    return this.spec.uid;
  }

  constructor(readonly system: FiberSystem, readonly spec: FiberSpec) {
    this.realm = spec.realm ?? system.defaultRealm;
    this.host = createEffectHost(spec.uid, this.system.observer);
    this.host.effect = (callback, label) => effect(this.host, callback, label);
    if (spec.parent) {
      spec.parent.children.add(this);
      // 子 fiber 的退役登记在父 effect/host 上：父 update/依赖撤回时 unloadHost 会
      // 执行它，旧子 fiber 逆各一次；父重新 apply 时按新 uid 创建新子 fiber 并重新登记。
      (spec.parent.host.effects as Disposer[]).push(() => this.remove());
    }
    if (spec.autoProvide ?? true) {
      for (const key of spec.provide) {
        this.provide(key, spec.values?.get(key.symbol) ?? key.name, {
          check: spec.checks?.get(key.symbol),
        });
      }
    }
  }

  provide<T>(key: CoeffectKey<T>, value: T, options: ProvideOptions = {}): Disposer {
    const previous = this.provided.get(key.symbol);
    if (previous) this.releaseBinding(previous);
    const binding = this.system.claim(key, this.realm, value, this, options.check, options.consult);
    this.provided.set(key.symbol, binding);
    let armed = true;
    return () => {
      if (!armed) return;
      armed = false;
      if (this.provided.get(key.symbol) === binding) this.provided.delete(key.symbol);
      this.releaseBinding(binding);
      this.finalizeRetiredBindings();
    };
  }

  async refresh(): Promise<void> {
    if (this.removeRequested || this.state.kind === "DISPOSED" || this.state.kind === "FAILED") return;
    const prior = this.inertia;
    if (prior) {
      await prior;
      if (this.inertia === prior) this.inertia = null;
    }
    if (this.removeRequested || this.isDisposed() || this.isFailed()) return;
    const target = this.system.viewFor(this.spec.inject, this.realm, this.uid);
    if (sameView(target, this.target)) return;
    this.target = target;
    const previous = this.state;
    const committed = "committed" in previous ? previous.committed : target ?? new Map();
    if (target === null) {
      this.state = {
        kind: "UNLOADING",
        dispose: "dispose" in previous ? previous.dispose : NOOP,
        committed,
      };
      this.inertia = this.unload();
    } else if (previous.kind === "ACTIVE") {
      // 非空 target 替换：先执行旧逆，再由 unload 尾部的 target 触发新 apply。
      this.state = {
        kind: "UNLOADING",
        dispose: "dispose" in previous ? previous.dispose : NOOP,
        committed,
      };
      this.inertia = this.unload();
    } else {
      this.state = { kind: "LOADING", iter: toIterator(NOOP), dispose: NOOP, committed };
      this.inertia = this.reload(target);
    }
    const running = this.inertia;
    this.system.track(running);
    await running;
    if (this.inertia === running) this.inertia = null;
  }

  /** 同 fiber 原地更新：显式 config 覆盖 spec.config，revision 递增，供 loader/HMR 观察。 */
  async update(config?: unknown): Promise<void> {
    if (this.removeRequested || this.state.kind === "DISPOSED") return;
    if (config !== undefined) (this.spec as { config?: unknown }).config = config;
    this.revision += 1;
    if (this.inertia) await this.inertia;
    if (this.removeRequested || this.isDisposed()) return;
    this.updating = true;
    try {
      if (this.state.kind === "FAILED") this.state = { kind: "PENDING" };
      if ("committed" in this.state) {
        const previous = this.state;
        this.target = null;
        this.state = { ...previous, kind: "UNLOADING" };
        await this.unload();
      }
      this.target = null;
      await this.refresh();
    } finally {
      this.updating = false;
      this.inertia = null;
    }
  }

  remove(): Promise<void> {
    if (this.state.kind === "DISPOSED") return Promise.resolve();
    if (this.removing) return this.removing;
    this.removeRequested = true;
    this.target = null;
    const childRemovals = [...this.children].map((child) => child.remove());
    const running = this.inertia;
    this.removing = (async () => {
      if (running) await running.catch(() => undefined);
      if (!this.isDisposed() && this.state.kind !== "PENDING" && this.state.kind !== "FAILED") {
        const previous = this.state;
        this.state = {
          kind: "UNLOADING",
          dispose: "dispose" in previous ? previous.dispose : NOOP,
          committed: "committed" in previous ? previous.committed : new Map(),
        };
        await this.unload();
      } else if (!this.isDisposed()) {
        this.releaseProvided();
        this.clearDependencies();
        this.finalizeDisposed();
      }
      const results = await Promise.allSettled(childRemovals);
      const errors = results
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => result.reason);
      if (errors.length > 0) throw new AggregateError(errors, "child fiber teardown 失败");
      this.inertia = null;
    })();
    this.system.track(this.removing);
    return this.removing;
  }

  private async reload(target: View): Promise<void> {
    try {
      if (this.loaded) this.releaseProvided();
      const source: Effect = await (this.spec.apply ? this.spec.apply(this.host, this.spec.config) : NOOP);
      const dispose: Disposer = await execute(source, () => this.target === target && !this.removeRequested);
      if (this.target === target && !this.removeRequested) {
        this.commitDependencies(target);
        this.loaded = true;
        this.state = { kind: "ACTIVE", dispose, committed: target };
        // 旧 committed view 已切换，回收此刻已无人引用的 retired binding。
        for (const binding of this.dependencies.values()) binding.provider.finalizeRetiredBindings();
        this.system.notify(this.spec.provide, this.realm);
      } else {
        const previous = this.state;
        this.state = {
          kind: "UNLOADING",
          dispose,
          committed: "committed" in previous ? previous.committed : target,
        };
        this.inertia = this.unload();
        await this.inertia;
      }
    } catch (error) {
      this.releaseProvided();
      const cleanup = await Promise.allSettled([unloadHost(this.host)]);
      const cleanupErrors = cleanup
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .flatMap((result) => flattenErrors(result.reason));
      this.clearDependencies();
      for (const binding of this.retiredBindings) binding.available = false;
      this.retiredBindings.clear();
      this.loaded = false;
      this.state = {
        kind: "FAILED",
        error: cleanupErrors.length > 0 ? new AggregateError([error, ...cleanupErrors], "fiber load 失败") : error,
      };
    }
  }

  private async unload(): Promise<void> {
    // 保留旧 committed view：非空 target 替换时 unload 尾部的 reload 读取的仍是旧值，
    // 直到新 effect 成功提交后才切换，避免 teardown/apply 中途看到半更新状态。
    const previousCommitted: View = "committed" in this.state ? this.state.committed : new Map();
    this.releaseProvided();
    const deadline = Date.now() + this.system.guardTimeoutMs;
    while (true) {
      const activeDependents = [...this.dependents].filter((fiber) =>
        "committed" in fiber.state &&
        [...fiber.state.committed.values()].some((impl) =>
          [...this.retiredBindings].some((binding) => binding.impl === impl)
        )
      );
      if (activeDependents.length === 0) break;
      if (Date.now() >= deadline) {
        // 有界超时：显式记错并继续 teardown，不再无限轮询；consumer 会在下一次
        // target 变化时通过 claim 通知收到撤回，不会永久悬挂。
        this.system.recordGuardTimeout(
          {
            uid: this.uid,
            waitedMs: this.system.guardTimeoutMs,
            dependents: activeDependents.map((fiber) => fiber.uid),
          },
          new Error(
            `FIBER_GUARD_TIMEOUT: ${this.uid} 等待 ${activeDependents.map((fiber) => fiber.uid).join(",")} 去活超过 ${this.system.guardTimeoutMs}ms`
          )
        );
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const errors: unknown[] = [];
    if (this.state.kind === "UNLOADING") {
      const results = await Promise.allSettled([this.state.dispose(), unloadHost(this.host)]);
      errors.push(
        ...results
          .filter((result): result is PromiseRejectedResult => result.status === "rejected")
          .flatMap((result) => flattenErrors(result.reason))
      );
    }
    this.clearDependencies();
    if (!this.updating) {
      for (const binding of this.retiredBindings) binding.available = false;
      this.retiredBindings.clear();
    }
    this.loaded = false;
    this.finalizeRetiredBindings();
    if (this.removeRequested) {
      this.finalizeDisposed();
    } else {
      this.state = { kind: "PENDING" };
      if (this.target !== null) {
        const next = this.target;
        this.state = { kind: "LOADING", iter: toIterator(NOOP), dispose: NOOP, committed: previousCommitted };
        this.inertia = this.reload(next);
        await this.inertia;
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, "fiber unload teardown 失败");
  }

  private commitDependencies(target: View): void {
    this.clearDependencies();
    for (const [key, impl] of target) {
      const binding = this.system.bindingForImpl(key, this.realm, impl);
      if (!binding) continue;
      this.dependencies.set(key.symbol, binding);
      binding.provider.dependents.add(this);
      binding.provider.committedDependents.add(this.uid);
    }
  }

  private clearDependencies(): void {
    for (const binding of this.dependencies.values()) {
      binding.provider.dependents.delete(this);
      binding.provider.committedDependents.delete(this.uid);
      binding.provider.finalizeRetiredBindings();
    }
    this.dependencies.clear();
  }

  private releaseProvided(): void {
    for (const binding of [...this.provided.values()]) this.releaseBinding(binding);
    this.provided.clear();
  }

  private releaseBinding(binding: ProviderBinding): void {
    if (binding.released) return;
    this.system.release(binding);
    this.retiredBindings.add(binding);
  }

  private finalizeRetiredBindings(): void {
    for (const binding of this.retiredBindings) {
      if (binding.provider.dependents.size > 0) continue;
      // 仍有 fiber 在 committed view 中引用该 impl（在途 reload 需读旧值）时保持可用。
      const stillCommitted = [...this.system.fibers.values()].some(
        (fiber) =>
          "committed" in fiber.state &&
          [...fiber.state.committed.values()].some((impl) => impl === binding.impl)
      );
      if (stillCommitted) continue;
      binding.available = false;
      this.retiredBindings.delete(binding);
    }
  }

  private isDisposed(): boolean {
    return this.state.kind === "DISPOSED";
  }

  private isFailed(): boolean {
    return this.state.kind === "FAILED";
  }

  private finalizeDisposed(): void {
    this.releaseProvided();
    this.clearDependencies();
    for (const binding of this.retiredBindings) binding.available = false;
    this.retiredBindings.clear();
    this.loaded = false;
    this.system.unsubscribe(this);
    this.spec.parent?.children.delete(this);
    if (this.system.fibers.get(this.uid) === this) this.system.fibers.delete(this.uid);
    this.state = { kind: "DISPOSED" };
  }
}
