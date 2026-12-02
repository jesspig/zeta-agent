import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args";

describe("CLI 参数解析", () => {
  test("无参数默认 TUI 模式", () => {
    expect(parseArgs([])).toEqual({
      mode: "tui",
      prompt: undefined,
      help: false,
      version: false,
      profile: "local-safe",
      capabilities: false,
      watchDirs: [],
      patchLayer: [],
      dumpConfig: false,
    });
  });

  test("--headless 走 headless（print）模式并携带提示词", () => {
    expect(parseArgs(["--headless", "hello", "world"])).toEqual({
      mode: "headless",
      prompt: "hello world",
      help: false,
      version: false,
      profile: "local-safe",
      capabilities: false,
      watchDirs: [],
      patchLayer: [],
      dumpConfig: false,
    });
  });

  test("--print/--json/--rpc 选择对应模式", () => {
    expect(parseArgs(["--print", "x"]).mode).toBe("headless");
    expect(parseArgs(["--json", "x"]).mode).toBe("json");
    expect(parseArgs(["--rpc", "x"]).mode).toBe("rpc");
  });

  test("--help 与 --version 标志", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["-v"]).version).toBe(true);
  });

  test("未知选项抛错", () => {
    expect(() => parseArgs(["--bogus"])).toThrow("UNKNOWN_OPTION");
  });

  test("互斥模式标志 fail-closed 并给出可读错误", () => {
    expect(() => parseArgs(["--headless", "--json", "x"]))
      .toThrow(/MUTUALLY_EXCLUSIVE_FLAGS: --headless 与 --json 不能同时使用/);
    expect(() => parseArgs(["--print", "--headless", "x"]))
      .toThrow(/MUTUALLY_EXCLUSIVE_FLAGS: --print 与 --headless 不能同时使用/);
    expect(() => parseArgs(["--rpc", "--daemon"]))
      .toThrow(/每次调用只能选择一个运行模式/);
  });

  test("互斥退出动作标志 fail-closed，不与模式标志互斥", () => {
    expect(() => parseArgs(["--help", "--version"]))
      .toThrow(/MUTUALLY_EXCLUSIVE_FLAGS: --help 与 --version 不能同时使用/);
    expect(() => parseArgs(["--capabilities", "--dump-config"]))
      .toThrow(/只能选择一个退出动作标志/);
    expect(parseArgs(["--capabilities", "--profile", "local-full"]).capabilities).toBe(true);
  });
});
