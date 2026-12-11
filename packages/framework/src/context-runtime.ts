import type {
  CoeffectKey,
  Component,
  Disposer,
  EffectCallback,
  EffectObserver,
  FiberContext,
  ProvideOptions,
} from "./types";
import { createEffectHost, effect as runEffect, NOOP } from "@zeta-agent/cordis/effect";
import {
  bindFiber,
  bindRealm,
  bindResolver,
  createNode,
  createProxy,
  get as reflectGet,
  intercept as reflectIntercept,
  isolate as reflectIsolate,
  set as reflectSet,
  INACTIVE_ACCESS,
  ISOLATE,
  type ReflectNode,
} from "@zeta-agent/cordis/reflect";
import { FiberSystem, type Fiber, type FiberSpec } from "@zeta-agent/cordis/fiber";
import type { Context, ContextFiber } from "./context-types";
import { CONTEXT_DISPOSED, VERSION_MISMATCH, acceptedVersion } from "./context-keys";
import { disposeInternals, track, type Internals } from "./context-internals";

function makeContext(
  base: Internals,
  node: ReflectNode = base.node,
  realm = base.realm,
  owner?: Fiber,
  attach = false,
  ownsRealm?: boolean
): Context {
  const host = owner?.host ?? (
    node === base.node && realm === base.realm
      ? base.host
      : createEffectHost(`${base.host.uid}:ctx:${++base.uidSeed.value}`, base.observer)
  );
  const internals: Internals = {
    ...base,
    host,
    node,
    realm,
    owner,
    pending: new Set(),
    resources: new Set(),
    children: new Set(),
    disposed: false,
    ownsRealm: ownsRealm ?? base.ownsRealm,
    ownedListeners: new Map(),
    ...(attach ? { parent: base } : {}),
  };
  if (attach) base.children.add(internals);

  const assertActive = (): void => {
    if (internals.disposed) throw new Error(CONTEXT_DISPOSED);
  };

  const effect = (callback: EffectCallback, label?: string): Disposer => {
    assertActive();
    return runEffect(internals.host, () => callback(context), label);
  };

  function get<T>(key: CoeffectKey<T>): T;
  function get<T>(key: CoeffectKey<T>, strict: false): T | undefined;
  function get<T>(key: CoeffectKey<T>, strict = true): T | undefined {
    if (internals.disposed) {
      if (!strict) return undefined;
      throw new Error(INACTIVE_ACCESS);
    }
    return reflectGet(internals.node, key, strict) as T | undefined;
  }

  const proxy = <T extends object>(): T => {
    assertActive();
    return createProxy<T>(internals.node);
  };

  const write = <T>(
    key: CoeffectKey<T>,
    value: T,
    options: ProvideOptions | undefined,
    mode: "set" | "provide"
  ): Disposer => {
    assertActive();
    for (let cursor: ReflectNode | null = internals.node; cursor; cursor = cursor.parent) {
      cursor.keys.set(key.symbol, key);
      if (cursor[ISOLATE].has(key.symbol)) break;
    }
    if (mode === "set") {
      const restore = reflectSet(internals.node, key, value);
      const announce = (): void => internals.system.notify([key], realm);
      announce();
      let armed = true;
      const dispose: Disposer = () => {
        if (!armed) return;
        armed = false;
        internals.resources.delete(dispose);
        restore();
        announce();
      };
      internals.resources.add(dispose);
      return dispose;
    }
    if (internals.owner) return internals.owner.provide(key, value, options);
    const uid = `provider:${++internals.uidSeed.value}:${key.symbol.description ?? key.name}`;
    const fiber = internals.system.create({
      uid,
      inject: [],
      provide: [key],
      realm,
      autoProvide: false,
      apply: () => NOOP,
    });
    const releaseValue = fiber.provide(key, value, options);
    const ready = fiber.refresh();
    track(internals, ready);
    let armed = true;
    const dispose: Disposer = () => {
      if (!armed) return;
      armed = false;
      internals.resources.delete(dispose);
      releaseValue();
      void fiber.remove();
    };
    internals.resources.add(dispose);
    return dispose;
  };

  const provide = <T>(key: CoeffectKey<T>, value: T, options?: ProvideOptions): Disposer =>
    write(key, value, options, "provide");

  const set = <T>(key: CoeffectKey<T>, value: T): Disposer => write(key, value, undefined, "set");

  const isolate = <T>(key: CoeffectKey<T>, realm?: symbol): FiberContext => {
    assertActive();
    const nextRealm = realm ?? Symbol(key.symbol.description ?? key.name);
    return makeContext(internals, reflectIsolate(internals.node, key, nextRealm), nextRealm, undefined, true, true);
  };

  const intercept = <T>(key: CoeffectKey<T>, metadata: unknown): FiberContext => {
    assertActive();
    internals.intercepted.set(key.symbol, metadata);
    return makeContext(internals, reflectIntercept(internals.node, key, metadata), realm, undefined, true, false);
  };

  const use = <P>(component: Component<P>, config?: P): ContextFiber => {
    assertActive();
    const uid = `fiber:${++internals.uidSeed.value}`;
    const fiberNode = createNode(uid, internals.node, [...component.inject, ...component.provide]);
    bindRealm(fiberNode, realm);
    for (const key of component.provide) {
      internals.providerVersions.set(key.symbol, { uid, version: component.version });
    }
    const spec: FiberSpec = {
      uid,
      inject: component.inject,
      provide: component.provide,
      config,
      realm,
      parent: internals.owner,
      autoProvide: false,
      apply: (_host, appliedConfig) => {
        if (component.accepts !== undefined) {
          for (const key of component.inject) {
            const expected = acceptedVersion(component.accepts, key);
            if (expected === undefined) continue;
            const provider = internals.providerVersions.get(key.symbol);
            if (provider?.version !== expected) {
              const id = key.symbol.description ?? key.name;
              throw new Error(
                `${VERSION_MISMATCH}: ${component.name} accepts ${id}@${expected}, provider=${provider?.version ?? "<unversioned>"}`
              );
            }
          }
        }
        return component.apply(fiberCtx, appliedConfig as P);
      },
    };
    const fiber = internals.system.create(spec);
    bindFiber(fiberNode, fiber);
    const fiberCtx = makeContext(internals, fiberNode, realm, fiber);
    const ready = fiber.refresh();
    track(internals, ready);
    return {
      uid,
      get state() {
        return fiber.state;
      },
      ready,
      update: (config?: unknown) => fiber.update(config),
      get revision() {
        return fiber.revision;
      },
      remove: () => {
        for (const key of component.provide) {
          if (internals.providerVersions.get(key.symbol)?.uid === uid) {
            internals.providerVersions.delete(key.symbol);
          }
        }
        return fiber.remove();
      },
    };
  };

  const on = (name: string, listener: (payload: unknown) => void): Disposer => {
    assertActive();
    const realms = internals.listeners.get(name) ?? new Map<symbol, Set<(payload: unknown) => void>>();
    const bucket = realms.get(internals.realm) ?? new Set<(payload: unknown) => void>();
    bucket.add(listener);
    realms.set(internals.realm, bucket);
    internals.listeners.set(name, realms);
    let armed = true;
    const off: Disposer = () => {
      if (!armed) return;
      armed = false;
      bucket.delete(listener);
      internals.ownedListeners.get(name)?.delete(off);
    };
    const owned = internals.ownedListeners.get(name) ?? new Set<Disposer>();
    owned.add(off);
    internals.ownedListeners.set(name, owned);
    return off;
  };

  const emit = (name: string, payload?: unknown): void => {
    if (internals.disposed) return;
    const bucket = internals.listeners.get(name)?.get(internals.realm);
    for (const listener of [...(bucket ?? [])]) listener(payload);
  };

  const notify = async (keys?: readonly CoeffectKey<any>[]): Promise<void> => {
    assertActive();
    await Promise.all([...internals.pending].map((promise) => promise.catch(() => undefined)));
    internals.system.notify(keys, keys === undefined || internals.node.parent === null ? undefined : realm);
    await internals.system.drain();
  };

  const dispose: Disposer = () => disposeInternals(internals);

  const context: Context = {
    uid: internals.host.uid,
    realm,
    effect,
    get,
    set,
    isolate,
    intercept,
    provide,
    use,
    on,
    emit,
    notify,
    dispose,
    proxy,
  };
  return context;
}

let contextSeed = 0;

export function createContext(
  options: { uid?: string; observer?: EffectObserver; realm?: symbol } = {}
): Context {
  const uid = options.uid ?? `ctx:${++contextSeed}`;
  const realm = options.realm ?? Symbol(`realm:${uid}`);
  const node = createNode(uid, null, []);
  const system = new FiberSystem(options.observer);
  bindRealm(node, realm);
  bindResolver(node, (key, requestedRealm) => system.committedFor(key, requestedRealm));
  return makeContext({
    host: createEffectHost(uid, options.observer),
    node,
    system,
    pending: new Set(),
    resources: new Set(),
    children: new Set(),
    disposed: false,
    ownsRealm: true,
    listeners: new Map(),
    ownedListeners: new Map(),
    intercepted: new Map(),
    realm,
    providerVersions: new Map(),
    uidSeed: { value: 0 },
    ...(options.observer ? { observer: options.observer } : {}),
  });
}

export function notify(ctx: Context, keys?: readonly CoeffectKey<any>[]): Promise<void> {
  return ctx.notify(keys);
}

export function createView<T extends object>(ctx: Context): T {
  return ctx.proxy<T>();
}

export function createCompatAccessor<T extends object>(ctx: Context): T {
  const view = ctx.proxy<T>();
  const registryAccessor = {
    get<K>(key: CoeffectKey<K>): K {
      return (view as unknown as Record<PropertyKey, K>)[key.symbol] as K;
    },
  };
  return new Proxy(view, {
    get(target, prop, receiver) {
      if (prop === "registry") return registryAccessor;
      return Reflect.get(target, prop, receiver);
    },
  });
}

export function use<P>(ctx: Context, component: Component<P>, config?: P): ContextFiber {
  return ctx.use(component, config);
}

export function on(ctx: Context, name: string, listener: (payload: unknown) => void): Disposer {
  return ctx.on(name, listener);
}
