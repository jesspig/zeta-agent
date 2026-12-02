import type { Disposer, EffectObserver } from "./types";
import type { EffectHost } from "@zeta-agent/cordis/effect";
import type { ReflectNode } from "@zeta-agent/cordis/reflect";
import { FiberSystem, type Fiber } from "@zeta-agent/cordis/fiber";

export interface Internals {
  readonly host: EffectHost;
  readonly node: ReflectNode;
  readonly system: FiberSystem;
  /** 每个 context 独立持有 pending/资源/子 context，撤销子树时不误伤兄弟 realm。 */
  readonly pending: Set<Promise<unknown>>;
  readonly resources: Set<Disposer>;
  readonly children: Set<Internals>;
  readonly parent?: Internals;
  disposed: boolean;
  /** 拥有独立 realm：仅 root 与 isolate 派生为真；intercept/fiber 与父共享 realm。 */
  readonly ownsRealm: boolean;
  /** 事件监听器按 realm 分桶：事件名 → realm → 监听器集合，避免派生 context 共享监听表。 */
  readonly listeners: Map<string, Map<symbol, Set<(payload: unknown) => void>>>;
  /** 本 context 实例自己注册的 listener 逆：dispose 只回收自己，不碰父/兄弟 realm 的桶。 */
  readonly ownedListeners: Map<string, Set<Disposer>>;
  readonly intercepted: Map<symbol, unknown>;
  /** 事件隔离域：root 独占一个 realm，isolate 分配新 realm，intercept/fiber 继承父 realm。 */
  readonly realm: symbol;
  /** accepts 校验用的版本注册表：provider fiber 在 use 装配时登记其声明版本。 */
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

/** 逆操作统一从子到父：子 realm 的 host/资源先回收，父 realm 不受兄弟撤销影响。 */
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

  // 只有拥有独立 realm 的 context 才回收该 realm 的 fiber；intercept 与父共享 realm，
  // 单独 dispose 它不能顺带卸掉父/兄弟的 fiber。
  const fibers = internals.ownsRealm
    ? [...internals.system.fibers.values()].filter(
        (fiber) => internals.node.parent === null || fiber.realm === internals.realm
      )
    : [];
  for (const fiber of fibers) results.push(await settle(() => fiber.remove()));
  results.push(await settle(() => internals.host.dispose()));

  // 只回收本实例注册的监听；intercept/derived 与父共享 realm，不能删父亲的桶。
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
