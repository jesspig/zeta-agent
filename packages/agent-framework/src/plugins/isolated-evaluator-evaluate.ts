import type { ProcessLauncher } from "@zeta-agent/process";
import { verifyPluginSourceDigest, DEFAULT_EVALUATE_LIMITS } from "./plugin-source";
import { isResultMessage } from "./isolated-protocol";
import { defaultPluginProcessLauncher, linesFrom, drain, PluginEvaluationError, reconciliation } from "./isolated-evaluator-worker-process";
import { buildPluginWorkerEnv } from "./isolated-evaluator-worker-env";
import { workerPath } from "./isolated-evaluator-worker-path";
import { IsolatedPluginImpl } from "./isolated-evaluator-plugin-runtime";
import type { PluginSource } from "./plugin-source";
import type { InvocationGate, IsolatedPlugin, PluginProcessLauncher, EvalSpawn } from "./isolated-evaluator-types";

export interface EvaluateOptions {
  readonly signal?: AbortSignal;
  readonly invocationGate?: InvocationGate;
  /** 摘要校验后的宿主策略钩子；抛错即失败关闭且不启动 worker。 */
  readonly beforeEvaluate?: (source: PluginSource) => void | Promise<void>;
  /** 显式批准不可信源码求值；默认关闭，仅供已审查的测试或集成路径使用。 */
  readonly allowUntrustedEvaluation?: boolean;
  readonly launcher?: PluginProcessLauncher;
  /** 统一进程 seam：注入后作为默认 launcher 的实现；launcher 显式提供时优先生效。 */
  readonly processLauncher?: ProcessLauncher;
  /** 兼容旧注入点；新代码应使用 launcher。 */
  readonly spawnImpl?: EvalSpawn;
  readonly execPath?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly terminateGraceMs?: number;
}

/**
 * 隔离求值入口：
 * 1. 宿主先做 SHA-256 digest 校验，不匹配立即拒绝；
 * 2. digest 校验后执行宿主策略钩子，untrusted 默认拒绝；
 * 3. 子进程（process.execPath + 随包 worker）内用受限 vm 求值顶层代码，环境按白名单过滤；
 * 4. 返回只含序列化贡献的受限宿主代理；函数执行一律 IPC。
 */
export async function evaluatePluginSource(
  source: PluginSource,
  options: EvaluateOptions = {}
): Promise<IsolatedPlugin> {
  if (source?.kind !== "PluginSource") throw new Error("PLUGIN_SOURCE_INVALID");
  const sourceLimits = { ...DEFAULT_EVALUATE_LIMITS, ...(source.limits ?? {}) };
  // 校验在宿主进行且早于任何子进程创建：格式/长度/不匹配立即拒绝。
  verifyPluginSourceDigest(source, sourceLimits);
  await options.beforeEvaluate?.(source);
  if (source.trusted !== true && options.allowUntrustedEvaluation !== true) {
    throw new Error(
      "PLUGIN_UNTRUSTED_EVALUATION_DENIED: source.trusted must be true unless allowUntrustedEvaluation is explicitly enabled"
    );
  }

  const timeoutMs = sourceLimits.timeoutMs!;
  const invokeTimeoutMs = sourceLimits.invokeTimeoutMs!;
  const terminateGraceMs = options.terminateGraceMs ?? 200;
  const memoryFlag = `--max-old-space-size=${sourceLimits.maxOldSpaceMb!}`;
  const execPath = options.execPath ?? process.execPath;
  const launcher = options.launcher ?? (
    options.spawnImpl !== undefined
      ? { spawn: options.spawnImpl }
      : options.processLauncher === undefined
        ? defaultPluginProcessLauncher
        : {
            spawn: (command, args, spawnOptions) => {
              const child = options.processLauncher!.launch({
                command,
                args,
                ...(spawnOptions.cwd === undefined ? {} : { cwd: spawnOptions.cwd }),
                ...(spawnOptions.env === undefined ? {} : { env: spawnOptions.env }),
              });
              return {
                get pid() { return child.pid; },
                stdin: child.stdin,
                stdout: child.stdout,
                stderr: child.stderr,
                exited: child.exited,
                kill: () => child.kill(),
              };
            },
          }
  );
  const child = launcher.spawn(execPath, [memoryFlag, workerPath()], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    // 显式传 env，避免 node:child_process 在缺省时继承整个 process.env。
    env: buildPluginWorkerEnv(options.env),
  });
  void drain(child.stderr);
  const lines = linesFrom(child.stdout, sourceLimits.maxOutputBytes ?? DEFAULT_EVALUATE_LIMITS.maxOutputBytes!);
  const pluginHolder: { current?: IsolatedPluginImpl } = {};
  let aborted = false;
  const onAbort = (): void => {
    aborted = true;
    pluginHolder.current?.setTermination("unknown", "cancel");
    child.kill();
  };
  if (options.signal?.aborted === true) onAbort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    child.stdin.write(
      `${JSON.stringify({
        t: "init",
        name: source.name,
        source: source.source,
        digest: source.digest,
        limits: {
          timeoutMs,
          invokeTimeoutMs,
          maxOutputBytes: sourceLimits.maxOutputBytes,
          maxContributions: sourceLimits.maxContributions,
        },
      })}\n`
    );
    const raw = await new Promise<string>((done, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abortListener = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        reject(new PluginEvaluationError("PLUGIN_EVAL_ABORTED", "plugin evaluation aborted", "unknown", reconciliation("cancel")));
      };
      timer = setTimeout(() => {
        reject(
          new PluginEvaluationError(
            "PLUGIN_EVAL_TIMEOUT",
            `plugin evaluation exceeded ${timeoutMs}ms`,
            "unknown",
            reconciliation("timeout")
          )
        );
      }, timeoutMs + terminateGraceMs);
      if (options.signal?.aborted === true) abortListener();
      else options.signal?.addEventListener("abort", abortListener, { once: true });
      void (async () => {
        try {
          const iterator = lines;
          const next = await iterator.next();
          if (next.done === true) throw new Error("PLUGIN_EVAL_EOF");
          done(next.value);
        } catch (error) {
          if (error instanceof Error && error.message === "PLUGIN_OUTPUT_LIMIT") {
            reject(
              new PluginEvaluationError(
                "PLUGIN_OUTPUT_LIMIT",
                "worker output exceeded byte limit",
                "unknown",
                reconciliation("output-limit")
              )
            );
          } else {
            reject(error);
          }
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          options.signal?.removeEventListener("abort", abortListener);
        }
      })();
    });

    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      throw new PluginEvaluationError("PLUGIN_RESULT_INVALID", "result is not JSON", "confirmed");
    }
    if (!isResultMessage(message)) {
      throw new PluginEvaluationError("PLUGIN_RESULT_INVALID", "result shape invalid", "confirmed");
    }
    if (!message.ok) {
      const code = message.code ?? "PLUGIN_EVAL_FAILED";
      if (code === "PLUGIN_EVAL_TIMEOUT") {
        throw new PluginEvaluationError(code, message.error ?? "plugin evaluation timed out", "unknown", reconciliation("timeout"));
      }
      throw new PluginEvaluationError(code, message.error ?? "plugin evaluation failed", "confirmed");
    }
    const plugin = new IsolatedPluginImpl({
      source,
      result: message,
      child,
      lines,
      gate: options.invocationGate,
      invokeTimeoutMs,
      terminateGraceMs,
    });
    pluginHolder.current = plugin;
    plugin.startReading();
    return plugin;
  } catch (error) {
    child.kill();
    if (error instanceof PluginEvaluationError) throw error;
    const reason = (error as Error)?.message;
    const code = aborted
      ? "PLUGIN_EVAL_ABORTED"
      : reason === "PLUGIN_EVAL_TIMEOUT"
        ? "PLUGIN_EVAL_TIMEOUT"
        : reason === "PLUGIN_OUTPUT_LIMIT"
          ? "PLUGIN_OUTPUT_LIMIT"
          : "PLUGIN_EVAL_FAILED";
    throw new PluginEvaluationError(
      code,
      error instanceof Error ? error.message : String(error),
      "unknown",
      reconciliation(aborted ? "cancel" : reason === "PLUGIN_OUTPUT_LIMIT" ? "output-limit" : "eval")
    );
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

