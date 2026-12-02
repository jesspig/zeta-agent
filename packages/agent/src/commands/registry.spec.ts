import { describe, expect, test } from "bun:test";
import { createCommandRegistry, parseCommand, type CommandSpec } from "./registry";

describe("命令解析", () => {
  test("/name 与 /name 参数（空格与冒号两种形式）", () => {
    expect(parseCommand("/model")).toEqual({ name: "model", args: [], raw: "/model" });
    expect(parseCommand("/model gpt-4o")).toEqual({
      name: "model",
      args: ["gpt-4o"],
      raw: "/model gpt-4o",
    });
    expect(parseCommand("/model:gpt-4o")).toEqual({
      name: "model",
      args: ["gpt-4o"],
      raw: "/model:gpt-4o",
    });
  });

  test("非斜杠输入返回 undefined", () => {
    expect(parseCommand("hello")).toBeUndefined();
    expect(parseCommand("")).toBeUndefined();
  });
});

describe("注册/消费契约", () => {
  const realSpec = (): CommandSpec => ({
    name: "model",
    description: "切换模型",
    category: "model",
    handler: () => {},
  });

  test("注册表空起步：无后端命令不再占位，执行返回 UNKNOWN_COMMAND", async () => {
    const registry = createCommandRegistry();
    expect(registry.list()).toEqual([]);
    for (const name of ["mcp", "model", "quit", "reload"]) {
      const result = await registry.execute(`/${name}`);
      expect(result.ok).toBe(false);
      expect(result.error).toBe("UNKNOWN_COMMAND");
    }
    expect(await registry.execute("not-a-command")).toEqual({
      ok: false, name: "", args: [], error: "INVALID_COMMAND",
    });
  });

  test("注册契约：handler 缺失即失败关闭，空 handler 不能进入目录", () => {
    const registry = createCommandRegistry();
    const noHandler = { name: "phantom", description: "占位", category: "runtime" } as CommandSpec;
    expect(() => registry.register(noHandler)).toThrow("command.register: handler required");
    expect(registry.list()).toEqual([]);
    expect(() => registry.register({ ...realSpec(), name: "" })).toThrow("command.register: name required");
  });

  test("消费契约：execute 将 name/args/raw 原样交给真实 handler，并等待异步后端", async () => {
    const registry = createCommandRegistry();
    const seen: { name: string; args: readonly string[]; raw: string }[] = [];
    registry.register({
      ...realSpec(),
      handler: async (context) => {
        await Promise.resolve();
        seen.push({ ...context });
      },
    });
    const result = await registry.execute("/model  gpt-4o  fast");
    expect(result).toEqual({ ok: true, name: "model", args: ["gpt-4o", "fast"] });
    expect(seen).toEqual([{ name: "model", args: ["gpt-4o", "fast"], raw: "/model  gpt-4o  fast" }]);
  });

  test("list 反映注册、覆盖同名与 disposer 撤销；旧 disposer 不撤销后来注册", () => {
    const registry = createCommandRegistry();
    const first = realSpec();
    const stop = registry.register(first);
    expect(registry.list()).toEqual([first]);
    const replacement: CommandSpec = { ...first, description: "新后端" };
    const stopReplacement = registry.register(replacement);
    stop();
    stop();
    expect(registry.list()).toEqual([replacement]);
    stopReplacement();
    expect(registry.list()).toEqual([]);
    registry.register({ name: "deploy", description: "部署", category: "custom", handler: () => {} });
    expect(registry.list().map((command) => command.name)).toEqual(["deploy"]);
  });
});
