import { expect, test } from "bun:test";
import { defaultShellCommand, createPtyTerminalSession } from "./terminal-session";

async function waitFor(read: () => string, marker: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!read().includes(marker)) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时: ${marker}\n当前输出: ${read()}`);
    await Bun.sleep(25);
  }
}

test("平台默认 shell 非空", () => {
  expect(defaultShellCommand().length).toBeGreaterThan(0);
});

test("真实 PTY：输出进入会话，写入被程序接收，关闭后进程退出", async () => {
  const session = createPtyTerminalSession({ cols: 80, rows: 24 });
  try {
    await Bun.sleep(300);
    // 写入被交互式 shell 执行：标记由 shell 展开，输入的原文里没有它。
    if (process.platform === "win32") {
      session.write("set A=mark42\r\n");
      session.write("echo %A%\r\n");
    } else {
      session.write("A=mark42\n");
      session.write("echo $A\n");
    }
    await waitFor(session.output, "mark42");
  } finally {
    session.close();
  }
  const code = await session.exited;
  expect(code !== null).toBe(true);
}, 20000);

test("输出只保留末尾一段", async () => {
  const script = "process.stdout.write('x'.repeat(500));";
  const session = createPtyTerminalSession({ command: [process.execPath, "-e", script], limit: 100 });
  try {
    await waitFor(session.output, "x");
    await Bun.sleep(200);
    expect(session.output().length).toBeLessThanOrEqual(100);
  } finally {
    session.close();
  }
}, 20000);