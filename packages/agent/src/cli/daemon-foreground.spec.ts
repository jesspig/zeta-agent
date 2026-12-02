import { expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../../..");
const entry = join(root, "apps/zeta-cli/src/index.ts");
const daemonSource = join(root, "apps/zeta-cli/src/daemon.ts");
const TEST_TOKEN = "wnwcyiey-dtgkqymctaw-vltpo-6bvkmc6iw7ha1eqr";

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ZETA_DAEMON_TOKEN;
  delete env.ZETA_BASE_URL;
  delete env.ZETA_API_KEY;
  delete env.ZETA_MODEL;
  return env;
}

function waitExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<number | null> {
  return new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => reject(new Error("FOREGROUND_EXIT_TIMEOUT")), timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
}

test("前台 daemon 入口同时注册 SIGINT/SIGTERM 排空停机，且只注册一次", () => {
  const source = readFileSync(daemonSource, "utf8");
  const at = source.indexOf("export async function runDaemonMode");
  expect(at).toBeGreaterThanOrEqual(0);
  const body = source.slice(at);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    expect(body).toContain(`process.once("${signal}", stop)`);
  }
  expect(body.indexOf("await handle.stop()")).toBeGreaterThan(body.indexOf("new Promise<void>"));
});

test("前台 daemon 入口缺 token 显式失败关闭", async () => {
  const child = spawn(process.execPath, [entry, "--daemon"], {
    cwd: root,
    env: cleanEnv(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.resume();
  const code = await waitExit(child, 10_000);
  expect(code).not.toBe(0);
  expect(stderr).toContain("DAEMON_TOKEN_REQUIRED");
});
