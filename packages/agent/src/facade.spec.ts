import { describe, expect, test } from "bun:test";
import * as facade from "./facade";

describe("T-25 agent facade and plugin assembly", () => {
  test("facade runtime export surface contains only public API", () => {
    expect(Object.keys(facade).sort()).toEqual([
      "AGENT_ERROR_CODES",
      "DEFAULT_ASSEMBLY",
      "createAgent",
      "createCapabilityProber",
      "defineCompatExtension",
      "defineDurableExtension",
      "listAssembly",
    ]);
  });

  test("default assembly manifest lists builtins, skills and session but no research seams", () => {
    const assembly = facade.listAssembly();

    expect(assembly).toEqual(facade.DEFAULT_ASSEMBLY);
    for (const name of ["read", "bash", "powershell", "write", "edit", "ls", "grep", "find"]) {
      expect(assembly).toContain(`builtin:${name}`);
    }
    expect(assembly).toContain("skills:registry");
    expect(assembly).toContain("session:store");
    for (const mode of ["interactive", "print", "json", "rpc"]) {
      expect(assembly).toContain(`mode:${mode}`);
    }

    for (const id of assembly) {
      expect(id).toMatch(/^(builtin|skills|session|mode|service):/);
      expect(id).not.toMatch(/seam|research|evolution|rsi|evidence|fitness|experience|strategy/i);
    }
  });

  test("compat and durable extension facades normalize to the same AgentPlugin shape", () => {
    const tool = { name: "echo", execute: (input: string) => input };
    const handler = () => {};

    const fromCompat = facade.defineCompatExtension("ext:compat", (api) => {
      api.registerTool(tool);
      api.on("agent_start", handler);
    });
    const fromDurable = facade.defineDurableExtension("ext:durable", {
      tools: [tool],
      hooks: [{ event: "agent_start", handler }],
    });

    expect(fromCompat.kind).toBe("AgentPlugin");
    expect(fromDurable.kind).toBe("AgentPlugin");
    expect(fromCompat.contributions.map((item) => item.kind).sort()).toEqual(["hook", "tool"]);
    expect(fromDurable.contributions.map((item) => item.kind).sort()).toEqual(["hook", "tool"]);
    expect(fromCompat.contributions.find((item) => item.kind === "tool")).toEqual({
      kind: "tool",
      tool,
    });
  });

  test("createAgent exposes prompt/continue/subscribe/abort/waitForIdle and emits events", async () => {
    const agent = facade.createAgent({
      streamFn: async function* () {
        yield "hello";
      },
    });

    expect(typeof agent.prompt).toBe("function");
    expect(typeof agent.continue).toBe("function");
    expect(typeof agent.subscribe).toBe("function");
    expect(typeof agent.abort).toBe("function");
    expect(typeof agent.waitForIdle).toBe("function");

    const seen: string[] = [];
    const dispose = agent.subscribe((event) => {
      seen.push(event.type);
    });

    const messages = (await agent.prompt("hi")).messages;
    await agent.waitForIdle();

    expect(seen).toContain("agent_start");
    expect(seen).toContain("turn_start");
    expect(seen).toContain("message_start");
    expect(seen).toContain("message_end");
    expect(seen).toContain("agent_end");
    expect(messages.map((item) => item.content)).toContain("hi");
    expect(messages.map((item) => item.content)).toContain("hello");

    const continued = (await agent.continue()).messages;
    expect(continued.length).toBeGreaterThan(messages.length);

    dispose();
    agent.abort();
    expect(agent.aborted).toBe(true);
  });

  test("思考强度随请求传递且可运行时切换", async () => {
    const seen: (string | undefined)[] = [];
    const agent = facade.createAgent({
      reasoningEffort: "low",
      streamFn: async function* (request) {
        seen.push(request.reasoningEffort);
        yield "ok";
      },
    });
    expect(agent.reasoningEffort).toBe("low");
    await agent.prompt("one");
    agent.setReasoningEffort("high");
    expect(agent.reasoningEffort).toBe("high");
    await agent.prompt("two");
    expect(seen).toEqual(["low", "high"]);
  });
});

describe("T-09 createAgent PluginApiSurface 装配", () => {
  test("createAgent 运行时可达 capabilities()/onEffect()/addRedactor()", () => {
    const agent = facade.createAgent();

    expect(typeof agent.capabilities).toBe("function");
    expect(typeof agent.onEffect).toBe("function");
    expect(typeof agent.addRedactor).toBe("function");
  });

  test("capabilities() 返回 security backend 的探测结果副本", () => {
    const agent = facade.createAgent();
    const probed = agent.capabilities();

    // 默认 local-safe 后端提供真实结构化文件边界，但不把宿主进程执行伪装成隔离 active。
    expect(probed).toEqual({
      isolation: "unsupported",
      seccomp: "unsupported",
      fsConfinement: "active",
      auditSink: "unsupported",
      egressDefaultDeny: "unsupported",
    });
    probed.isolation = "degraded";
    expect(agent.capabilities().isolation).toBe("unsupported");
  });

  test("onEffect() 注册 handler 并返回可撤销的 disposer", () => {
    const agent = facade.createAgent();
    const seen: string[] = [];
    const stop = agent.onEffect((meta) => {
      seen.push(meta.label);
    });
    expect(typeof stop).toBe("function");

    agent.emitEffect({ label: "root", children: [] });
    expect(seen).toEqual(["root"]);

    stop();
    agent.emitEffect({ label: "again", children: [] });
    expect(seen).toEqual(["root"]);
  });

  test("addRedactor() 经 observability logger 在发送前脱敏，可撤销", () => {
    const emitted: string[] = [];
    const agent = facade.createAgent({
      observability: {
        runId: "run-1",
        sink: (message) => emitted.push(message.message),
      },
    });
    const stop = agent.addRedactor({ match: /sk-[A-Za-z0-9]+/g, replace: "[REDACTED]" });
    expect(typeof stop).toBe("function");

    agent.logger.forFiber("f").info("token sk-abc123 present");
    expect(emitted[0]).toBe("token [REDACTED] present");

    stop();
    agent.logger.forFiber("f").info("token sk-abc123 present");
    expect(emitted[1]).toBe("token sk-abc123 present");
  });

  test("事件日志经 logger sink 旁路输出，且脱敏在写入 sink 前生效", async () => {
    const emitted: string[] = [];
    const agent = facade.createAgent({
      observability: { runId: "run-2", sink: (message) => emitted.push(message.message) },
      streamFn: async function* () {
        yield "token sk-xyz999 present";
      },
    });
    agent.addRedactor({ match: /sk-[A-Za-z0-9]+/g, replace: "[REDACTED]" });

    await agent.prompt("sk-usertoken123");
    await agent.waitForIdle();

    expect(emitted.length).toBeGreaterThan(0);
    for (const message of emitted) {
      expect(message.includes("sk-")).toBe(false);
    }
    expect(emitted.some((message) => message.includes("[REDACTED]"))).toBe(true);
  });
});
