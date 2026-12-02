import { describe, expect, test } from "bun:test";
import { filterProcessEnv, MINIMAL_ENV_ALLOWLIST } from "./env";
import { createNodeProcessLauncher } from "./launcher";

describe("统一进程 seam", () => {
  test("默认最小 allow-list：只保留白名单键，凭据与 NODE_OPTIONS 不可能透传", () => {
    const env = filterProcessEnv({
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      GITHUB_TOKEN: "secret",
      ZETA_API_KEY: "secret",
      NODE_OPTIONS: "--require evil",
      CUSTOM: "keep",
    });
    expect(env).toEqual({ PATH: "/usr/bin", SystemRoot: "C:\\Windows" });
    expect(MINIMAL_ENV_ALLOWLIST).toContain("PATH");
  });

  test("显式 allowlist 也只能缩小范围，未列名键一律剥离", () => {
    const env = filterProcessEnv(
      { PATH: "/usr/bin", HOME: "/home/user", LANG: "C" },
      { allowlist: ["LANG"] },
    );
    expect(env).toEqual({ LANG: "C" });
  });

  test("默认 node launcher 执行真实 argv 并收集 stdout", async () => {
    const launcher = createNodeProcessLauncher();
    const child = launcher.launch({
      command: process.execPath,
      args: ["-e", "process.stdout.write('seam-ok')"],
      stdio: { stdin: "ignore" },
    });
    let output = "";
    if (child.stdout !== null) {
      for await (const chunk of child.stdout) output += String(chunk);
    }
    expect(await child.exited).toBe(0);
    expect(output).toContain("seam-ok");
    expect(launcher.confinement).toBe("none");
  });
});