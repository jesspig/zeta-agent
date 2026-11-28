/** 已加载的单个扩展条目。 */
export interface LoadedExtension {
  readonly path: string;
  readonly exports: Record<string, unknown>;
  readonly generation: number;
}

/** 加载失败记录。 */
export interface LoadFailure {
  readonly path: string;
  readonly error: unknown;
}

/** 一次加载/重载的结果快照。 */
export interface LoadResult {
  readonly entries: readonly LoadedExtension[];
  readonly failures: readonly LoadFailure[];
  readonly generation: number;
}

export interface ExtensionLoader {
  /** 首次加载：登记文件路径并求值。 */
  load(paths: readonly string[]): Promise<LoadResult>;
  /** 重新求值上次登记的全部路径；失败项保留旧导出（closure rule）。 */
  reload(): Promise<LoadResult>;
  /** 当前 generation（每次 load/reload 推进一次）。 */
  readonly generation: number;
  /** 终止全部存活隔离 worker（含历史世代，幂等）；调用后旧 exports.default 的 IPC 通道失效。 */
  dispose(): Promise<void>;
}

import {
  evaluatePluginSource,
  type InvocationGate,
  type IsolatedPlugin,
} from "@zeta-agent/agent-framework";
import { compatDigest, wrapCompatSource } from "../plugins/isolated-compat";

export interface IsolatedLoaderOptions {
  /**
   * 信任审查（T-15 项目信任门的接线点）：返回 true 才允许宿主注册可执行项；
   * 缺省一律视为不可信——不可信默认拒绝（fail-closed，D-04/T-13）。
   */
  readonly trustReview?: (path: string) => boolean;
  /** 显式允许求值不可信源码；仅测试/显式 opt-in 场景，生产禁止。 */
  readonly allowUntrustedEvaluation?: boolean;
  /** IPC 门禁装配（IF-06/T-11）：注入后隔离插件的全部 handler 调用经此门禁收口。 */
  readonly invocationGate?: InvocationGate;
  readonly execPath?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * 隔离扩展加载器（T-13 接线）。
 *
 * TS 源文件经 Bun.build 内存构建为 cjs 产物，求值不再走 data URL `import()`
 * ——改为 PluginSource（源码+SHA-256 摘要+信任级别）经 evaluatePluginSource 在
 * 子进程 node:vm 空 realm（codeGeneration 关闭）中求值：宿主永不执行插件源码，
 * 函数调用一律 IPC。产物一律经 wrapCompatSource 包装调用（见 isolated-compat）：
 * compat 风味源码注册真实贡献；default-export 数据风味过桥为纯数据投影
 * （函数丢弃）。exports.default = IsolatedPlugin（信任边界对象，含 digest/贡献）。
 * 不可信源码默认拒绝。
 */
export function createExtensionLoader(options: IsolatedLoaderOptions = {}): ExtensionLoader {
  let generation = 0;
  let registry: readonly string[] = [];
  let entries: readonly LoadedExtension[] = [];
  let failures: readonly LoadFailure[] = [];
  // 求值成功即持有 worker 句柄；dispose 时全部终止（含被 closure rule 保留的旧代）。
  const live: IsolatedPlugin[] = [];

  async function evaluate(path: string): Promise<Record<string, unknown>> {
    const built = await Bun.build({
      entrypoints: [path],
      format: "cjs",
      target: "bun",
    });
    if (!built.success) {
      throw new Error(`BUILD_FAILED: ${built.logs.map((log) => String(log)).join("; ")}`);
    }
    const output = built.outputs[0];
    if (output === undefined) throw new Error("BUILD_FAILED: no output");
    const code = await output.text();
    const source = wrapCompatSource(code, path);
    const trusted = options.trustReview?.(path) ?? false;
    const digest = compatDigest(source);
    const isolated = await evaluatePluginSource(
      {
        kind: "PluginSource",
        name: path.split(/[\\/]/).pop() ?? path,
        source,
        digest,
        trusted,
        origin: path,
      },
      {
        allowUntrustedEvaluation: options.allowUntrustedEvaluation ?? false,
        ...(options.invocationGate === undefined ? {} : { invocationGate: options.invocationGate }),
        ...(options.execPath === undefined ? {} : { execPath: options.execPath }),
        ...(options.env === undefined ? {} : { env: options.env }),
      },
    );
    live.push(isolated);
    return { default: isolated, isolated: true };
  }

  async function evaluateAll(paths: readonly string[]): Promise<{
    entries: readonly LoadedExtension[];
    failures: readonly LoadFailure[];
  }> {
    const nextEntries: LoadedExtension[] = [];
    const nextFailures: LoadFailure[] = [];
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));

    for (const path of paths) {
      try {
        const exports = await evaluate(path);
        nextEntries.push({ path, exports, generation });
      } catch (error) {
        nextFailures.push({ path, error });
        const previous = byPath.get(path);
        if (previous !== undefined) nextEntries.push(previous);
      }
    }
    return { entries: nextEntries, failures: nextFailures };
  }

  return {
    async load(paths) {
      generation += 1;
      const gen = generation;
      registry = [...paths];
      const result = await evaluateAll(registry);
      // 旧操作晚完成时不得覆盖更新的快照。
      if (gen !== generation) return { entries, failures, generation };
      entries = result.entries;
      failures = result.failures;
      return { entries, failures, generation };
    },
    async reload() {
      if (registry.length === 0) {
        entries = [];
        failures = [];
        return { entries, failures, generation };
      }
      generation += 1;
      const gen = generation;
      const result = await evaluateAll(registry);
      if (gen !== generation) return { entries, failures, generation };
      entries = result.entries;
      failures = result.failures;
      return { entries, failures, generation };
    },
    get generation() {
      return generation;
    },
    async dispose() {
      const pending = live.splice(0);
      await Promise.allSettled(pending.map((plugin) => plugin.terminate()));
    },
  };
}
