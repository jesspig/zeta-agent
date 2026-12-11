import { exec } from "node:child_process";
import type { ShellCommandFn } from "@zeta-agent/tui";

const MAX_OUTPUT_CHARS = 8000;
const TIMEOUT_MS = 30000;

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
