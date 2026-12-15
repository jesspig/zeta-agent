import { describe, expect, test } from "bun:test";
import {
  createContext,
  createPluginTransaction,
  defineComponent,
  defineKey,
  type CoeffectKey,
  type ContextFiber,
} from "./index";

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("T-03 scenario: rollback recovery", () => {
  test("success path: gated async apply completes, consumer sees mounted value, cleanup runs once at dispose", async () => {
    const svc = defineKey<string>("@zeta-agent/scenario-lifecycle", "rollback-success");
    const gate = deferred();
    const events: string[] = [];
    const seen: string[] = [];
    const ctx = createContext();
    const provider = ctx.use(
      defineComponent({
        name: "rollback-success-provider",
        provide: [svc],
        apply: async (fiber) => {
          await gate.promise;
          fiber.effect(() => () => {
            events.push("effect-cleanup");
          });
          fiber.provide(svc, "mounted-v1");
          return () => {
            events.push("provider-teardown");
          };
        },
      }),
    );
    const consumer = ctx.use(
      defineComponent({
        name: "rollback-success-consumer",
        inject: [svc],
        apply: (fiber) => {
          seen.push(fiber.get(svc));
          return () => {};
        },
      }),
    );
    await consumer.ready;
    expect(consumer.state.kind).toBe("PENDING");
    expect(seen).toEqual([]);

    gate.resolve();
    await provider.ready;
    await ctx.notify([svc]);
    expect(provider.state.kind).toBe("ACTIVE");
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["mounted-v1"]);
    expect(ctx.get(svc)).toBe("mounted-v1");
    expect(events).toEqual([]);

    await ctx.dispose();
    expect([...events].sort()).toEqual(["effect-cleanup", "provider-teardown"]);
  });

  test("failure path: apply failing mid-mount rolls back effect and provide, same key remounts clean", async () => {
    const svc = defineKey<string>("@zeta-agent/scenario-lifecycle", "rollback-failure");
    const events: string[] = [];
    const seen: string[] = [];
    const ctx = createContext();
    const consumer = ctx.use(
      defineComponent({
        name: "rollback-failure-consumer",
        inject: [svc],
        apply: (fiber) => {
          seen.push(fiber.get(svc));
          return () => {};
        },
      }),
    );
    await consumer.ready;
    const bad = ctx.use(
      defineComponent({
        name: "rollback-failure-provider",
        provide: [svc],
        apply: async (fiber) => {
          fiber.provide(svc, "bad-val");
          fiber.effect(() => () => {
            events.push("effect-cleanup");
          });
          await tick();
          events.push("apply-throwing");
          throw new Error("scenario-apply-boom");
        },
      }),
    );
    await bad.ready;
    expect(bad.state.kind).toBe("FAILED");
    expect(events).toEqual(["apply-throwing", "effect-cleanup"]);
    expect(() => ctx.get(svc)).toThrow("CAPABILITY_EXPIRED");

    await ctx.notify([svc]);
    expect(consumer.state.kind).toBe("PENDING");
    expect(seen).toEqual([]);

    const good = ctx.use(
      defineComponent({
        name: "rollback-recovery-provider",
        provide: [svc],
        apply: (fiber) => {
          fiber.provide(svc, "good-val");
          return () => {};
        },
      }),
    );
    await good.ready;
    await ctx.notify([svc]);
    expect(good.state.kind).toBe("ACTIVE");
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["good-val"]);
    expect(ctx.get(svc)).toBe("good-val");

    await ctx.dispose();
    expect(events.filter((entry) => entry === "effect-cleanup")).toHaveLength(1);
  });
});

describe("T-03 scenario: dependency start and stop", () => {
  test("start: late provider component activates pending consumer with its value", async () => {
    const svc = defineKey<string>("@zeta-agent/scenario-lifecycle", "dependency-late");
    const gate = deferred();
    const events: string[] = [];
    const seen: string[] = [];
    const ctx = createContext();
    const consumer = ctx.use(
      defineComponent({
        name: "dependency-late-consumer",
        inject: [svc],
        apply: (fiber) => {
          seen.push(fiber.get(svc));
          return () => {};
        },
      }),
    );
    await consumer.ready;
    expect(consumer.state.kind).toBe("PENDING");
    expect(seen).toEqual([]);

    const provider = ctx.use(
      defineComponent({
        name: "dependency-late-provider",
        provide: [svc],
        apply: async (fiber) => {
          await gate.promise;
          fiber.effect(() => () => {
            events.push("provider-effect-cleanup");
          });
          fiber.provide(svc, "late-v1");
          return () => {
            events.push("provider-teardown");
          };
        },
      }),
    );
    gate.resolve();
    await provider.ready;
    await ctx.notify([svc]);
    expect(provider.state.kind).toBe("ACTIVE");
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["late-v1"]);
    expect(events).toEqual([]);

    await ctx.dispose();
    expect([...events].sort()).toEqual(["provider-effect-cleanup", "provider-teardown"]);
  });

  test("stop: releasing provide twice tears consumer down once, re-provide reactivates, dispose is idempotent", async () => {
    const svc = defineKey<string>("@zeta-agent/scenario-lifecycle", "dependency-stop");
    const events: string[] = [];
    const seen: string[] = [];
    const ctx = createContext();
    const consumer = ctx.use(
      defineComponent({
        name: "dependency-stop-consumer",
        inject: [svc],
        apply: (fiber) => {
          const value = fiber.get(svc);
          seen.push(value);
          return () => {
            events.push("consumer-teardown:" + value);
          };
        },
      }),
    );
    await consumer.ready;
    expect(consumer.state.kind).toBe("PENDING");

    const release = ctx.provide(svc, "one");
    await ctx.notify([svc]);
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["one"]);

    release();
    release();
    await ctx.notify([svc]);
    expect(consumer.state.kind).toBe("PENDING");
    expect(events).toEqual(["consumer-teardown:one"]);
    expect(() => ctx.get(svc)).toThrow("CAPABILITY_EXPIRED");

    const releaseTwo = ctx.provide(svc, "two");
    await ctx.notify([svc]);
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["one", "two"]);

    releaseTwo();
    await ctx.dispose();
    await ctx.dispose();
    expect(events).toEqual(["consumer-teardown:one", "consumer-teardown:two"]);
  });
});

describe("T-03 scenario: reload transaction", () => {
  test("success: update(config) switches the consumer-visible value and retires the old generation once", async () => {
    const svc = defineKey<string>("@zeta-agent/scenario-lifecycle", "reload-update");
    const events: string[] = [];
    const seen: string[] = [];
    const ctx = createContext();
    const provider = ctx.use(
      defineComponent<{ v: string }>({
        name: "reload-update-provider",
        provide: [svc],
        apply: async (fiber, config) => {
          await tick();
          events.push("apply:" + config.v);
          fiber.provide(svc, config.v);
          return () => {
            events.push("teardown:" + config.v);
          };
        },
      }),
      { v: "v1" },
    );
    const consumer = ctx.use(
      defineComponent({
        name: "reload-update-consumer",
        inject: [svc],
        apply: (fiber) => {
          seen.push(fiber.get(svc));
          return () => {};
        },
      }),
    );
    await provider.ready;
    await consumer.ready;
    await ctx.notify([svc]);
    expect(seen).toEqual(["v1"]);
    const revisionBefore = provider.revision;

    const updating = provider.update({ v: "v2" });
    await tick();
    const notifying = ctx.notify([svc]);
    await updating;
    await notifying;
    await ctx.notify([svc]);
    expect(provider.state.kind).toBe("ACTIVE");
    expect(provider.revision).toBeGreaterThan(revisionBefore);
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["v1", "v2"]);
    expect(ctx.get(svc)).toBe("v2");
    expect(events.filter((entry) => entry === "teardown:v1")).toHaveLength(1);
    expect(events.filter((entry) => entry === "teardown:v2")).toHaveLength(0);

    await ctx.dispose();
  });

  test("failure: plugin transaction apply failure rolls back staged mounts and keeps committed base usable", async () => {
    const baseKey = defineKey<string>("@zeta-agent/scenario-lifecycle", "reload-tx-base");
    const x1Key = defineKey<string>("@zeta-agent/scenario-lifecycle", "reload-tx-x1");
    const x2Key = defineKey<string>("@zeta-agent/scenario-lifecycle", "reload-tx-x2");
    const ctx = createContext();
    const disposed: string[] = [];
    const applied: string[] = [];
    const seen: string[] = [];
    const handles: ContextFiber[] = [];
    let generation = 0;
    const stageMount = (name: string, key: CoeffectKey<string>, value: string) => ({
      name,
      install: () => {
        const handle = ctx.use(
          defineComponent({
            name,
            provide: [key],
            apply: (fiber) => {
              fiber.provide(key, value);
              return () => {};
            },
          }),
        );
        handles.push(handle);
        return () => {
          disposed.push(name);
          void handle.remove();
        };
      },
    });
    const consumer = ctx.use(
      defineComponent({
        name: "reload-tx-consumer",
        inject: [baseKey],
        apply: (fiber) => {
          seen.push(fiber.get(baseKey));
          return () => {};
        },
      }),
    );
    await consumer.ready;

    const baseTx = createPluginTransaction({ generation: () => generation });
    baseTx.stage([{ item: stageMount("base-prov", baseKey, "base-v1") }]);
    const baseResult = baseTx.commit({
      apply: (entry) => {
        applied.push(entry.item.name);
      },
    });
    await Promise.all(handles.map((handle) => handle.ready));
    await ctx.notify([baseKey]);
    expect(baseResult.error).toBeUndefined();
    expect(baseResult.installed.map((record) => record.entry.item.name)).toEqual(["base-prov"]);
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["base-v1"]);

    generation = 1;
    const failingTx = createPluginTransaction({ generation: () => generation });
    failingTx.stage([
      { item: stageMount("x1-prov", x1Key, "x1-val") },
      { item: stageMount("x2-prov", x2Key, "x2-val") },
    ]);
    const failed = failingTx.commit({
      apply: (entry) => {
        applied.push(entry.item.name);
        if (entry.item.name === "x2-prov") throw new Error("scenario-tx-apply-fail");
      },
    });
    await Promise.all(handles.map((handle) => handle.ready.catch(() => undefined)));
    await ctx.notify();
    await tick();
    expect(failed.error).toBeInstanceOf(Error);
    expect((failed.error as Error).message).toBe("scenario-tx-apply-fail");
    expect(failed.installed).toEqual([]);
    expect(failed.rolledBack.map((record) => record.entry.item.name)).toEqual(["x2-prov", "x1-prov"]);
    expect(disposed).toEqual(["x2-prov", "x1-prov"]);
    expect(applied).toEqual(["base-prov", "x1-prov", "x2-prov"]);
    expect(ctx.get(baseKey)).toBe("base-v1");
    expect(consumer.state.kind).toBe("ACTIVE");
    expect(seen).toEqual(["base-v1"]);
    expect(() => ctx.get(x1Key)).toThrow("CAPABILITY_EXPIRED");
    expect(() => ctx.get(x2Key)).toThrow("CAPABILITY_EXPIRED");

    await ctx.dispose();
  });
});

describe("T-03 scenario: interleaved independence", () => {
  test("positive: two roots gated providers complete out of order without crossing values", async () => {
    const key = defineKey<string>("@zeta-agent/scenario-lifecycle", "interleave-shared");
    const gateA = deferred();
    const gateB = deferred();
    const started: string[] = [];
    const makeRoot = (tag: string, gate: ReturnType<typeof deferred>) => {
      const ctx = createContext();
      const seen: string[] = [];
      const provider = ctx.use(
        defineComponent({
          name: tag + "-provider",
          provide: [key],
          apply: async (fiber) => {
            started.push(tag);
            await gate.promise;
            fiber.provide(key, tag + "-val");
            return () => {};
          },
        }),
      );
      const consumer = ctx.use(
        defineComponent({
          name: tag + "-consumer",
          inject: [key],
          apply: (fiber) => {
            seen.push(fiber.get(key));
            return () => {};
          },
        }),
      );
      return { ctx, provider, consumer, seen };
    };
    const a = makeRoot("A", gateA);
    const b = makeRoot("B", gateB);
    await tick();
    expect(started).toEqual(["A", "B"]);
    expect(a.consumer.state.kind).toBe("PENDING");
    expect(b.consumer.state.kind).toBe("PENDING");

    gateB.resolve();
    await b.provider.ready;
    await b.ctx.notify([key]);
    expect(b.consumer.state.kind).toBe("ACTIVE");
    expect(b.seen).toEqual(["B-val"]);
    expect(a.consumer.state.kind).toBe("PENDING");
    expect(a.seen).toEqual([]);
    expect(() => a.ctx.get(key)).toThrow("UNDECLARED_ACCESS");

    gateA.resolve();
    await a.provider.ready;
    await a.ctx.notify([key]);
    expect(a.consumer.state.kind).toBe("ACTIVE");
    expect(a.seen).toEqual(["A-val"]);
    expect(b.seen).toEqual(["B-val"]);
    expect(a.ctx.get(key)).toBe("A-val");
    expect(b.ctx.get(key)).toBe("B-val");

    await Promise.all([a.ctx.dispose(), b.ctx.dispose()]);
  });

  test("negative: provider churn in one root never pollutes the other root consumer", async () => {
    const key = defineKey<string>("@zeta-agent/scenario-lifecycle", "interleave-churn");
    const ctxA = createContext();
    const ctxB = createContext();
    const seenA: string[] = [];
    const seenB: string[] = [];
    const consumerA = ctxA.use(
      defineComponent({
        name: "churn-a-consumer",
        inject: [key],
        apply: (fiber) => {
          seenA.push(fiber.get(key));
          return () => {};
        },
      }),
    );
    const consumerB = ctxB.use(
      defineComponent({
        name: "churn-b-consumer",
        inject: [key],
        apply: (fiber) => {
          seenB.push(fiber.get(key));
          return () => {};
        },
      }),
    );
    const releaseA = ctxA.provide(key, "a-val");
    await consumerA.ready;
    await consumerB.ready;
    await Promise.all([ctxA.notify([key]), ctxB.notify([key])]);
    expect(seenA).toEqual(["a-val"]);
    expect(seenB).toEqual([]);

    const releaseB1 = ctxB.provide(key, "b1");
    await ctxB.notify([key]);
    expect(seenB).toEqual(["b1"]);
    expect(ctxA.get(key)).toBe("a-val");
    expect(seenA).toEqual(["a-val"]);

    releaseB1();
    await ctxB.notify([key]);
    expect(consumerB.state.kind).toBe("PENDING");
    expect(consumerA.state.kind).toBe("ACTIVE");
    expect(seenA).toEqual(["a-val"]);

    const releaseB2 = ctxB.provide(key, "b2");
    await ctxB.notify([key]);
    expect(consumerB.state.kind).toBe("ACTIVE");
    expect(seenB).toEqual(["b1", "b2"]);
    expect(ctxA.get(key)).toBe("a-val");
    expect(seenA).toEqual(["a-val"]);

    releaseA();
    releaseB2();
    await Promise.all([ctxA.dispose(), ctxB.dispose()]);
  });
});
