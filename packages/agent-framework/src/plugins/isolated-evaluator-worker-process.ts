import { Buffer } from "node:buffer";
import { createNodeProcessLauncher } from "@zeta-agent/process";
import type { EvalChild, EvalSpawn, PluginProcessLauncher } from "./isolated-evaluator-types";

export const DEFAULT_MAX_WORKER_LINE_BYTES = 1024 * 1024;

const defaultProcessLauncher = createNodeProcessLauncher();

export const defaultSpawn: EvalSpawn = (command, args, options) => {
  const child = defaultProcessLauncher.launch({
    command,
    args,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return {
    get pid() {
      return child.pid;
    },
    stdin: {
      write(data: string) {
        if (child.stdin.destroyed !== true) child.stdin.write(data);
      },
      end() {
        if (child.stdin.destroyed !== true) child.stdin.end();
      },
    },
    stdout: child.stdout as AsyncIterable<Uint8Array>,
    stderr: child.stderr === null ? null : (child.stderr as AsyncIterable<Uint8Array>),
    exited: child.exited,
    kill() {
      try {
        child.kill();
      } catch {
        // 已退出：视为已确认终止。
      }
    },
  };
};

export const defaultPluginProcessLauncher: PluginProcessLauncher = { spawn: defaultSpawn };

export class PluginEvaluationError extends Error {
  readonly code: string;
  readonly termination: "confirmed" | "unknown";
  readonly reconciliation?: string;

  constructor(code: string, message: string, termination: "confirmed" | "unknown", reconciliation?: string) {
    super(message);
    this.name = "PluginEvaluationError";
    this.code = code;
    this.termination = termination;
    if (reconciliation !== undefined) this.reconciliation = reconciliation;
  }
}

export function reconciliation(reason: string): string {
  return `PLUGIN_EVAL_TERMINATION_UNKNOWN:${reason};DO_NOT_RETRY`;
}

/** 按 UTF-8 字节限制单行输出；超限即抛错，由上层终止子进程。 */
export async function* linesFrom(
  stream: AsyncIterable<string | Uint8Array>,
  maxBytes = DEFAULT_MAX_WORKER_LINE_BYTES
): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of stream) {
    buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    if (Buffer.byteLength(buffer, "utf8") > maxBytes) throw new Error("PLUGIN_OUTPUT_LIMIT");
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.length > 0) yield line;
      index = buffer.indexOf("\n");
    }
  }
  if (buffer.length > 0) yield buffer;
}

export async function drain(stream: AsyncIterable<string | Uint8Array> | null | undefined): Promise<void> {
  if (stream === null || stream === undefined) return;
  for await (const _chunk of stream) {
    // 只消费，避免 stderr 背压；诊断由结果消息承载。
  }
}
