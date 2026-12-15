import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentPlugin } from "@zeta-agent/agent-framework";
import { createAgent } from "./facade";
import { createJsonlSessionStore } from "./session/jsonl-store";
import { createExperienceStore } from "./tenant/experience";
import { createTenantGovernance } from "./tenant/governance";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));

function tempStorePath(): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-scenario-tx-"));
  dirs.push(dir);
  return join(dir, "session.jsonl");
}

function directAgent(streamFn: () => AsyncIterable<unknown>) {
  return createAgent({
    includeBuiltins: false,
    emissionPolicy: "direct",
    streamFn: streamFn as never,
  });
}

function toolPlugin(name: string, serviceValue: string, toolName: string, disposeLog: string[]): AgentPlugin {
  return {
    kind: "AgentPlugin",
    name,
    install: () => () => {
      disposeLog.push("dispose:" + name);
    },
    contributions: [
      { kind: "service", name: "shared-svc", value: serviceValue },
      { kind: "tool", tool: { name: toolName, execute: async () => "ran:" + toolName } },
      { kind: "section", text: "SEC:" + serviceValue },
    ],
  };
}

function okStream(): AsyncIterable<string> {
  return (async function* () {
    yield "ok";
  })();
}

describe("T-03 agent scenario: rollback recovery", () => {
  test("success path: registered tool executes through a real prompt turn and lands in messages", async () => {
    let turn = 0;
    const executed: string[] = [];
    const agent = directAgent(async function* () {
      turn += 1;
      if (turn === 1) {
        yield { type: "tool_call", id: "c1", name: "emit-scn", arguments: JSON.stringify({ value: "x" }) };
        return;
      }
      yield "done";
    });
    agent.api.registerTool({
      name: "emit-scn",
      description: "emit",
      parameters: [],
      execute: () => {
        executed.push("emit-scn");
        return "EXEC";
      },
    } as never);
    expect(agent.toolNames).toEqual(["emit-scn"]);

    const result = await agent.prompt("go");
    expect(result.ok).toBe(true);
    expect(executed).toEqual(["emit-scn"]);
    expect(result.messages.map((message) => message.content)).toContain("EXEC");
    await agent.dispose();
  });

  test("failure path: first hot-swap install throwing leaves no generation, tool, or service behind", async () => {
    const agent = directAgent(okStream);
    const broken: AgentPlugin = {
      kind: "AgentPlugin",
      name: "bad-first",
      install: () => {
        throw new Error("first-boom");
      },
      contributions: [
        { kind: "service", name: "svc-first", value: "BAD" },
        { kind: "tool", tool: { name: "tool-bad", execute: async () => "bad" } },
      ],
    };
    expect(() => agent.hotSwapPlugin("first", broken)).toThrow("first-boom");
    await tick();
    expect(agent.hotPluginGenerations).toHaveLength(0);
    expect(agent.toolNames).toEqual([]);
    expect(agent.resolveService("svc-first")).toBeUndefined();

    const disposeLog: string[] = [];
    const good: AgentPlugin = {
      kind: "AgentPlugin",
      name: "good-first",
      install: () => () => {
        disposeLog.push("dispose:good-first");
      },
      contributions: [
        { kind: "service", name: "svc-first", value: "GOOD" },
        { kind: "tool", tool: { name: "tool-good", execute: async () => "good" } },
      ],
    };
    const handle = agent.hotSwapPlugin("first", good);
    await tick();
    expect(handle.status).toBe("ACTIVE");
    expect(agent.toolNames).toEqual(["tool-good"]);
    expect(agent.resolveService("svc-first")).toBe("GOOD");

    await agent.dispose();
    expect(disposeLog).toEqual(["dispose:good-first"]);
  });
});

describe("T-03 agent scenario: dependency start and stop", () => {
  test("start: service and tool registered through the api are visible to consumers", async () => {
    const agent = directAgent(okStream);
    const stopService = agent.api.addService("scn-dep-svc", "DEP1");
    const stopTool = agent.api.registerTool({
      name: "dep-tool",
      description: "dep",
      parameters: [],
      execute: () => "dep-ran",
    } as never);
    await tick();
    expect(agent.resolveService("scn-dep-svc")).toBe("DEP1");
    expect(agent.pluginServices.map((entry) => entry.name)).toContain("scn-dep-svc");
    expect(agent.toolNames).toContain("dep-tool");

    stopService();
    stopTool();
    await agent.dispose();
  });

  test("stop: disposing service and tool twice hides both, agent still answers, re-register works", async () => {
    const agent = directAgent(okStream);
    const stopService = agent.api.addService("scn-dep-svc", "DEP1");
    const stopTool = agent.api.registerTool({
      name: "dep-tool",
      description: "dep",
      parameters: [],
      execute: () => "dep-ran",
    } as never);
    await tick();
    expect(agent.resolveService("scn-dep-svc")).toBe("DEP1");
    expect(agent.toolNames).toContain("dep-tool");

    stopService();
    stopService();
    stopTool();
    stopTool();
    await tick();
    expect(agent.resolveService("scn-dep-svc")).toBeUndefined();
    expect(agent.toolNames).not.toContain("dep-tool");

    const result = await agent.prompt("hi");
    expect(result.ok).toBe(true);
    expect(result.messages.map((message) => message.content)).toContain("ok");

    const stopAgain = agent.api.addService("scn-dep-svc", "DEP2");
    await tick();
    expect(agent.resolveService("scn-dep-svc")).toBe("DEP2");
    stopAgain();
    await agent.dispose();
  });
});

describe("T-03 agent scenario: reload transaction", () => {
  test("success: hot-swap replaces service, tool, and section together and retires the old generation once", async () => {
    const agent = directAgent(okStream);
    const disposeLog: string[] = [];
    const first = agent.hotSwapPlugin("scn-plugin", toolPlugin("p-v1", "S1", "tool-v1", disposeLog));
    await tick();
    expect(first.status).toBe("ACTIVE");
    expect(agent.toolNames).toEqual(["tool-v1"]);
    expect(agent.resolveService("shared-svc")).toBe("S1");
    expect(agent.pluginSections.map((entry) => entry.text)).toEqual(["SEC:S1"]);

    const second = agent.hotSwapPlugin("scn-plugin", toolPlugin("p-v2", "S2", "tool-v2", disposeLog));
    await tick();
    expect(second.status).toBe("ACTIVE");
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(first.status).toBe("DISPOSED");
    expect(first.disposeCount).toBe(1);
    expect(disposeLog).toEqual(["dispose:p-v1"]);
    expect(agent.toolNames).toEqual(["tool-v2"]);
    expect(agent.resolveService("shared-svc")).toBe("S2");
    expect(agent.pluginSections.map((entry) => entry.text)).toEqual(["SEC:S2"]);

    await agent.dispose();
  });

  test("failure: hot-swap whose install throws keeps the previous generation fully usable, then a good swap lands", async () => {
    const agent = directAgent(okStream);
    const disposeLog: string[] = [];
    const first = agent.hotSwapPlugin("scn-plugin", toolPlugin("p-v1", "S1", "tool-v1", disposeLog));
    await tick();
    expect(first.status).toBe("ACTIVE");

    const broken: AgentPlugin = {
      kind: "AgentPlugin",
      name: "p-broken",
      install: () => {
        throw new Error("install-boom");
      },
      contributions: [
        { kind: "service", name: "shared-svc", value: "S-BAD" },
        { kind: "tool", tool: { name: "tool-bad", execute: async () => "bad" } },
        { kind: "section", text: "SEC:BAD" },
      ],
    };
    expect(() => agent.hotSwapPlugin("scn-plugin", broken)).toThrow("install-boom");
    await tick();
    expect(first.status).toBe("ACTIVE");
    expect(agent.hotPluginGenerations).toHaveLength(1);
    expect(agent.toolNames).toEqual(["tool-v1"]);
    expect(agent.resolveService("shared-svc")).toBe("S1");
    expect(agent.pluginSections.map((entry) => entry.text)).toEqual(["SEC:S1"]);
    expect(disposeLog).toEqual([]);

    const second = agent.hotSwapPlugin("scn-plugin", toolPlugin("p-v2", "S2", "tool-v2", disposeLog));
    await tick();
    expect(second.status).toBe("ACTIVE");
    expect(first.status).toBe("DISPOSED");
    expect(agent.toolNames).toEqual(["tool-v2"]);
    expect(agent.resolveService("shared-svc")).toBe("S2");
    expect(agent.pluginSections.map((entry) => entry.text)).toEqual(["SEC:S2"]);

    await agent.dispose();
  });
});

function tenantHarness(gates?: Readonly<Record<string, ReturnType<typeof deferred>>>) {
  const governance = createTenantGovernance({
    createExperienceStore: () => createExperienceStore(),
    tokensPerTenant: 20,
    createSessionStore: (principal) => createJsonlSessionStore({ path: tempStorePath(), sessionId: "sess-" + principal.spaceId }),
    createStreamFn: (principal) => async function* () {
      const gate = gates?.[principal.spaceId];
      if (gate !== undefined) await gate.promise;
      yield principal.spaceId + "-reply";
    },
  });
  const scopeA = governance.resolve({ spaceId: "space-a" });
  const scopeB = governance.resolve({ spaceId: "space-b" });
  const agentA = createAgent({ includeBuiltins: false, tenantScope: scopeA, streamFn: scopeA.streamFn });
  const agentB = createAgent({ includeBuiltins: false, tenantScope: scopeB, streamFn: scopeB.streamFn });
  const contents = (scope: typeof scopeA): string[] =>
    (scope.sessionStore?.projection().messages ?? []).map((message) => String(message.content));
  return { governance, scopeA, scopeB, agentA, agentB, contents };
}

describe("T-03 agent scenario: interleaved independence", () => {
  test("positive: gated tenant prompts finishing out of order keep separate session projections", async () => {
    const gateA = deferred();
    const gateB = deferred();
    const h = tenantHarness({ "space-a": gateA, "space-b": gateB });
    const promptA = h.agentA.prompt("hello-a");
    const promptB = h.agentB.prompt("hello-b");
    await tick();

    gateB.resolve();
    const resultB = await promptB;
    expect(resultB.ok).toBe(true);
    expect(h.contents(h.scopeB)).toEqual(["hello-b", "space-b-reply"]);
    expect(h.contents(h.scopeA)).not.toContain("hello-b");
    expect(h.contents(h.scopeA)).not.toContain("space-b-reply");

    gateA.resolve();
    const resultA = await promptA;
    expect(resultA.ok).toBe(true);
    await tick();
    expect(h.contents(h.scopeA)).toEqual(["hello-a", "space-a-reply"]);
    expect(h.contents(h.scopeB)).toEqual(["hello-b", "space-b-reply"]);
    expect(h.scopeA.sessionStore).not.toBe(h.scopeB.sessionStore);

    await h.agentA.dispose();
    await h.agentB.dispose();
    await h.governance.dispose();
  });

  test("negative: disposing tenant A realm mid-flight does not disturb tenant B prompts or projection", async () => {
    const h = tenantHarness();
    await Promise.all([h.agentA.prompt("hello-a"), h.agentB.prompt("hello-b")]);
    await tick();
    expect(h.contents(h.scopeA)).toEqual(["hello-a", "space-a-reply"]);
    expect(h.contents(h.scopeB)).toEqual(["hello-b", "space-b-reply"]);

    await h.governance.disposeRealm(h.scopeA.realm);
    await tick();
    expect(h.governance.scopes.size).toBe(1);
    await expect(h.governance.notify(h.scopeA.realm)).rejects.toThrow("REALM_SCOPE_MISSING");

    const after = await h.agentB.prompt("b-after");
    expect(after.ok).toBe(true);
    await tick();
    expect(h.contents(h.scopeB)).toEqual(["hello-b", "space-b-reply", "b-after", "space-b-reply"]);
    expect(h.contents(h.scopeA)).toEqual(["hello-a", "space-a-reply"]);

    await h.agentA.dispose();
    await h.agentB.dispose();
    await h.governance.dispose();
  });
});
