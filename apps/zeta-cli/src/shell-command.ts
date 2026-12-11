import { exec } from "node:child_process";
import type { ShellCommandFn } from "@zeta-agent/tui";

const MAX_OUTPUT_CHARS = 8000;
const TIMEOUT_MS = 30000;

/**
 * 本地 Shell 执行（IF-06 的 CLI 默认实现）：在工作目录以系统默认 shell 执行用户键入的命令，
 * 合并标准输出与错误输出并保留尾部，超时或非零退出标记为失败。
 */
export function createShellCommand(cwd: string): ShellCommandFn {
  return (command) =>
    new Promise((resolve) => {
      exec(command, { cwd, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        const combined = `${stdout}${stderr}`.trim();
        const output =
          combined.length > MAX_OUTPUT_CHARS
            ? combined.slice(-MAX_OUTPUT_CHARS)
            : combined.length > 0
              ? combined
              : error !== null
                ? error.message
                : "";
        resolve({ ok: error === null, output });
      });
    });
}
