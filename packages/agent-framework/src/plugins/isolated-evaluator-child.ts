import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createNodeProcessLauncher, filterProcessEnv, MINIMAL_ENV_ALLOWLIST } from "@zeta-agent/process";
import type { EvalChild, EvalSpawn, PluginProcessLauncher, ResultMessage, InvokeMessage } from "./isolated-evaluator-types";

const defaultProcessLauncher = createNodeProcessLauncher();

const defaultSpawn: EvalSpawn = (command, args, options) => {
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

const defaultPluginProcessLauncher: PluginProcessLauncher = { spawn: defaultSpawn };

const PLUGIN_WORKER_ENV_KEYS = new Map(
  MINIMAL_ENV_ALLOWLIST.map((key) => [key.toUpperCase(), key])
);

function buildPluginWorkerEnv(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const filtered = filterProcessEnv(overrides ?? process.env, { allowlist: MINIMAL_ENV_ALLOWLIST });
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(filtered)) {
    if (value === undefined) continue;
    env[PLUGIN_WORKER_ENV_KEYS.get(key.toUpperCase()) ?? key] = value;
  }
  return env;
}

function workerPath(): string {
  const candidate = fileURLToPath(new URL("./eval-worker.mjs", import.meta.url));
  if (!existsSync(candidate)) throw new Error("PLUGIN_WORKER_NOT_FOUND");
  return candidate;
}

const MAX_WORKER_LINE_BYTES = 1024 * 1024;

async function* linesFrom(stream: AsyncIterable<string | Uint8Array>): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of stream) {
    buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    if (Buffer.byteLength(buffer, "utf8") > MAX_WORKER_LINE_BYTES) throw new Error("PLUGIN_OUTPUT_LIMIT");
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

async function drain(stream: AsyncIterable<string | Uint8Array> | null | undefined): Promise<void> {
  if (stream === null || stream === undefined) return;
  for await (const _chunk of stream) {
    // 只消费，避免子进程 stderr 背压；诊断信息由结果消息承载。
  }
}

class PluginEvaluationError extends Error {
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

export { PluginEvaluationError };

function reconciliation(reason: string): string {
  return `PLUGIN_EVAL_TERMINATION_UNKNOWN:${reason};DO_NOT_RETRY`;
}

export { defaultPluginProcessLauncher, buildPluginWorkerEnv, workerPath, linesFrom, drain, reconciliation };
