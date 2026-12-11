import { expect, test } from "bun:test";
import { createShellCommand } from "./shell-command";

test("Shell 执行：成功命令返回 ok 与回显文本", async () => {
  const run = createShellCommand(process.cwd());
  const result = await run(process.platform === "win32" ? "echo zeta-shell-ok" : "echo zeta-shell-ok");
  expect(result.ok).toBe(true);
  expect(result.output).toContain("zeta-shell-ok");
});

test("Shell 执行：失败命令返回非 ok", async () => {
  const run = createShellCommand(process.cwd());
  const result = await run(process.platform === "win32" ? "exit 3" : "exit 3");
  expect(result.ok).toBe(false);
});
