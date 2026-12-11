import type { Disposer, EffectObserver } from "./types";
import type { EffectHost } from "@zeta-agent/cordis/effect";
import type { ReflectNode } from "@zeta-agent/cordis/reflect";
import { FiberSystem, type Fiber } from "@zeta-agent/cordis/fiber";

export interface Internals {
  readonly host: EffectHost;
  readonly node: ReflectNode;
  readonly system: FiberSystem;
  readonly pending: Set<Promise<unknown>>;
  readonly resources: Set<Disposer>;
  readonly children: Set<Internals>;
  readonly parent?: Internals;
  disposed: boolean;
  readonly ownsRealm: boolean;
  readonly listeners: Map<string, Map<symbol, Set<(payload: unknown) => void>>>;
  readonly ownedListeners: Map<string, Set<Disposer>>;
  readonly intercepted: Map<symbol, unknown>;
  readonly realm: symbol;
  readonly providerVersions: Map<symbol, { uid: string; version?: string }>;
  readonly uidSeed: { value: number };
  readonly observer?: EffectObserver;
  readonly owner?: Fiber;
}

export function track(internals: Internals, promise: Promise<unknown>): void {
  internals.pending.add(promise);
  const forget = () => {
    internals.pending.delete(promise);
  };
  void promise.then(forget, forget);
}

async function settle(run: () => unknown | Promise<unknown>): Promise<PromiseSettledResult<unknown>> {
  try {
    return { status: "fulfilled", value: await run() };
  } catch (reason) {
    return { status: "rejected", reason };
  }
}

export async function disposeInternals(internals: Internals): Promise<void> {
  if (internals.disposed) return;
  internals.disposed = true;
  const results: PromiseSettledResult<unknown>[] = [];

  for (const child of [...internals.children].reverse()) results.push(await settle(() => disposeInternals(child)));
  internals.children.clear();
  for (const dispose of [...internals.resources].reverse()) {
    internals.resources.delete(dispose);
    results.push(await settle(dispose));
  }

  const fibers = internals.ownsRealm
    ? [...internals.system.fibers.values()].filter(
        (fiber) => internals.node.parent === null || fiber.realm === internals.realm
      )
    : [];
  for (const fiber of fibers) results.push(await settle(() => fiber.remove()));
  results.push(await settle(() => internals.host.dispose()));

  for (const offs of internals.ownedListeners.values()) {
    for (const off of [...offs]) off();
  }
  internals.ownedListeners.clear();
  if (internals.ownsRealm) internals.system.disposeRealm(internals.realm);
  internals.pending.clear();
  internals.parent?.children.delete(internals);

  const errors = results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .flatMap((result) =>
      result.reason instanceof AggregateError ? result.reason.errors : [result.reason]
    );
  if (errors.length > 0) throw new AggregateError(errors, "context dispose teardown 失败");
}
