import { expect, test } from "bun:test";
import { assertQuiescent, observeDispose } from "@zeta-agent/framework";

test("teardown 聚合保留原始错误引用并给出状态终值", async () => {
  const original = new Error("DISPOSE_BOOM");
  let state = "active";
  const observation = observeDispose(() => {
    state = "failed";
    throw original;
  });

  expect(() => observation.wrapped()).toThrow("DISPOSE_BOOM");
  expect(observation.calls).toBe(1);
  expect(observation.errors[0]).toBe(original);
  expect(() => observation.assertOnce()).toThrow("DISPOSE_FAILED");

  const report = await assertQuiescent(() => ({ state }), { state: "failed" }, { timeoutMs: 20 });
  expect(report.settled).toBe(true);
  expect(report.last.state).toBe("failed");
});
