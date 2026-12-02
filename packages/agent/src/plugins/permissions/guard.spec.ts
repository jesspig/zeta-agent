import { describe, expect, test } from "bun:test";
import { createPermissionGate, type PermissionGate } from "./guard";
import { authorizeToolCall } from "../../facade/permission";

function decide(
  gate: PermissionGate,
  stage = "plan",
  tool = "search",
  input: Readonly<Record<string, unknown>> = {}
) {
  return authorizeToolCall({ subject: { stage, tool, input }, gate });
}

describe("T-18 纯数据门禁由唯一裁决入口消费", () => {
  test("门禁不再产出裁决，且未声明工具由 authorizeToolCall 拒绝", async () => {
    const gate = createPermissionGate();
    gate.declareTools([{ tool: "search", stages: ["plan"] }]);
    expect("authorize" in gate).toBe(false);
    expect(gate.toolsForStage("plan")).toEqual(["search"]);
    expect(gate.toolsForStage("build")).toEqual([]);

    expect((await decide(gate)).verdict).toBe("ALLOW");
    const denied = await decide(gate, "plan", "execute");
    expect(denied.verdict).toBe("DENY");
    expect(denied.reasons.join(" ")).toContain("STAGE_TOOL_UNDECLARED");
  });

  test("beforeToolCall 钩子按注册顺序参与裁决", async () => {
    const gate = createPermissionGate();
    gate.declareTools([{ tool: "search", stages: ["plan"] }]);
    const order: string[] = [];
    gate.addBeforeToolCall((_context, next) => {
      order.push("a");
      next({ behavior: "ALLOW" });
    });
    gate.addBeforeToolCall(async (_context, next) => {
      order.push("b");
      await Promise.resolve();
      next({ behavior: "ALLOW" });
    });

    const decision = await decide(gate);
    expect(order).toEqual(["a", "b"]);
    expect(decision.verdict).toBe("ALLOW");
    expect(gate.hookCount).toBe(2);
  });

  test("拒绝不可被后续允许翻转", async () => {
    const gate = createPermissionGate();
    gate.declareTools([{ tool: "search", stages: ["plan"] }]);
    gate.addBeforeToolCall((_context, next) => next({ behavior: "DENY", reason: "blocked" }));
    gate.addBeforeToolCall((_context, next) => next({ behavior: "ALLOW" }));
    const hookDenial = await decide(gate);
    expect(hookDenial.verdict).toBe("DENY");
    expect(hookDenial.reasons.join(" ")).toContain("blocked");

    const other = createPermissionGate();
    other.addBeforeToolCall((_context, next) => next({ behavior: "ALLOW" }));
    const buildDenial = await decide(other, "plan", "execute");
    expect(buildDenial.verdict).toBe("DENY");
    expect(buildDenial.reasons.join(" ")).toContain("STAGE_TOOL_UNDECLARED");
  });

  test("ASK 无审批通道时 fail-closed", async () => {
    const gate = createPermissionGate();
    gate.declareTools([{ tool: "search", stages: ["plan"] }]);
    gate.addBeforeToolCall((_context, next) => next({ behavior: "ASK", reason: "confirm" }));
    const denied = await decide(gate);
    expect(denied.verdict).toBe("DENY");
    expect(denied.reasons).toContain("confirm");
    expect(denied.approval).toMatchObject({ state: "unavailable", allowed: false });
  });

  test("next 调用两次抛出，disposer 精确移除自己的钩子", async () => {
    const gate = createPermissionGate();
    const dispose = gate.addBeforeToolCall((_context, next) => next({ behavior: "ALLOW" }));
    expect(gate.hookCount).toBe(1);
    dispose();
    expect(gate.hookCount).toBe(0);

    gate.declareTools([{ tool: "search", stages: ["plan"] }]);
    gate.addBeforeToolCall((_context, next) => {
      next({ behavior: "ALLOW" });
      next({ behavior: "ALLOW" });
    });
    let message = "";
    try {
      await decide(gate);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("BEFORE_TOOL_CALL_NEXT_TWICE");
  });

  test("门禁之间无隐式全局状态，声明 disposer 只移除自身授权", async () => {
    const first = createPermissionGate();
    const second = createPermissionGate();
    first.declareTools([{ tool: "a", stages: ["s"] }]);
    expect(first.toolsForStage("s")).toEqual(["a"]);
    expect(second.toolsForStage("s")).toEqual([]);
    expect((await decide(second, "s", "a")).verdict).toBe("DENY");

    const keep = first.declareTools([{ tool: "keep", stages: ["s"] }]);
    const drop = first.declareTools([{ tool: "drop", stages: ["s"] }]);
    expect(first.toolsForStage("s")).toEqual(["a", "drop", "keep"]);
    drop();
    expect(first.toolsForStage("s")).toEqual(["a", "keep"]);
    keep();
    expect(first.toolsForStage("s")).toEqual(["a"]);
    expect((await decide(first, "s", "keep")).verdict).toBe("DENY");
  });
});
