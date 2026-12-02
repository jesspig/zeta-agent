import { expect, test } from "bun:test";
import { assertNoResidue, assertQuiescent, createContext, observeDispose } from "@zeta-agent/framework";
import { createAgent } from "./facade";

test("真实 agent.dispose：在途 lease 归零、订阅无残留、disposer 恰好执行一次", async () => {
  const delivered: string[] = [];
  const agent = createAgent({
    includeBuiltins: false,
    emissionPolicy: "direct",
    streamFn: async function* () {
      yield "ok";
    },
  });
  const unsubscribe = observeDispose(agent.subscribe((event) => {
    delivered.push(event.type);
  }));
  await agent.prompt("first");
  expect(delivered.length).toBeGreaterThan(0);

  unsubscribe.invokeOnce();
  const before = { delivered: delivered.length };
  const disposal = observeDispose(() => agent.dispose());
  await disposal.wrapped();
  disposal.assertOnce();

  const report = await assertQuiescent(
    () => ({ leases: agent.activeLeaseCount, disposed: agent.disposed }),
    { leases: 0, disposed: true },
    { timeoutMs: 200 }
  );
  expect(report.samples.length).toBeGreaterThan(0);
  const after = await assertNoResidue(before, () => ({ delivered: delivered.length }), ["delivered"], { timeoutMs: 20 });
  expect(after.delivered).toBe(before.delivered);
  await expect(agent.prompt("second")).rejects.toThrow(/AGENT_DISPOSED/);
});

test("真实 context listener：退订后事件不再投递，assertNoResidue 可确认零残留", async () => {
  const ctx = createContext({ uid: "teardown-context-clean" });
  let seen = 0;
  const listener = () => {
    seen += 1;
  };
  const detach = observeDispose(ctx.on("teardown.probe", listener));
  ctx.emit("teardown.probe", "first");
  expect(seen).toBe(1);
  const before = { seen };

  detach.invokeOnce();
  const after = await assertNoResidue(
    before,
    () => {
      ctx.emit("teardown.probe", "after-detach");
      return { seen };
    },
    ["seen"],
    { timeoutMs: 20 }
  );
  expect(after.seen).toBe(1);
  await ctx.dispose();
});

test("负例：真实 context 未退订监听器被 assertNoResidue 抓到，不靠改阈值蒙混", async () => {
  const ctx = createContext({ uid: "teardown-context-leak" });
  let seen = 0;
  // 故意不调用返回的 disposer：生产事件总线仍会投递，这是可观察的真实残留。
  ctx.on("teardown.leak", () => {
    seen += 1;
  });
  ctx.emit("teardown.leak", "first");
  const before = { seen };
  await expect(
    assertNoResidue(
      before,
      () => {
        ctx.emit("teardown.leak", "after-expected-detach");
        return { seen };
      },
      ["seen"],
      { timeoutMs: 10, intervalMs: 5 }
    )
  ).rejects.toThrow("RESIDUE_DETECTED");
  expect(seen).toBeGreaterThan(before.seen);
  await ctx.dispose();
});
