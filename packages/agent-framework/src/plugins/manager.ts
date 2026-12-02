import type { Disposer } from "@zeta-agent/framework";
import {
  HookChain,
  type HookAddOptions,
  type HookChainOptions,
  type HookCycleFailure,
  type HookEntry,
  type HookFn,
  type HookRunOptions,
} from "./hook-chain";
import type { AgentPlugin } from "./types";

export interface AgentPluginManagerOptions {readonly hookChainOptions?: HookChainOptions;}

/**
 * 工具权限/安全链专用命名：这些链永远 rethrow，且不参与 legacy 兜底。
 * 普通 hook 的 no-throw 归一化不得在这里变成 fail-open。
 */
export const FAIL_CLOSED_HOOK_CHAINS: readonly string[] = Object.freeze([
  "beforeToolCall",
  "afterToolCall",
  "toolPermission",
]);

export function isFailClosedHookChain(name: string): boolean {
  return FAIL_CLOSED_HOOK_CHAINS.includes(name) || name.startsWith("security:") || name.startsWith("legacy:security:");
}

export type PluginStatus = "ACTIVE" | "FAILED";

/** 调用方可持有的 hook 快照：链名 → 拓扑排序后的活跃条目。 */
export type HookSnapshot = ReadonlyMap<string, readonly HookEntry<unknown>[]>;

export interface PluginStatusRecord {
  readonly plugin: AgentPlugin;
  readonly status: PluginStatus;
  readonly reason?: string;
}

interface MutablePluginStatus {
  plugin: AgentPlugin;
  status: PluginStatus;
  reason?: string;
}

interface ChainOptionsOverride {
  readonly rethrow?: boolean;
}

export interface ManagerRunOptions extends HookRunOptions {
  readonly failClosed?: boolean;
  /** 调用方持有的条目快照；在途 run/tool 据此执行旧引用，缺省取当前链快照。 */
  readonly snapshot?: HookSnapshot;
}

/**
 * AgentPlugin 单一管线：所有 hook 注册与执行都经此管理器；
 */
export class AgentPluginManager {
  private readonly chains = new Map<string, HookChain<unknown>>();
  private readonly disposers: Array<() => void> = [];
  private readonly installed: AgentPlugin[] = [];
  private readonly statuses: MutablePluginStatus[] = [];
  private readonly hookChainOptions: HookChainOptions;

  constructor(options: AgentPluginManagerOptions = {}) {
    this.hookChainOptions = { rethrow: false, ...options.hookChainOptions };
  }


  get installedPlugins(): readonly AgentPlugin[] {
    return [...this.installed];
  }

  get pluginStatuses(): readonly PluginStatusRecord[] {
    return this.statuses.map((record) => ({ ...record }));
  }

  /** 跨链的环检测报告；环内条目已在该链中被隔离为 FAILED。 */
  get cycleReport(): readonly HookCycleFailure[] {
    return [...this.chains.values()].flatMap((chain) => chain.cycles);
  }

  /** 取得（按需创建）命名 hook 链；工具链强制严格，普通链默认 no-throw。 */
  chain<I = unknown>(name: string, override?: ChainOptionsOverride): HookChain<I> {
    let chain = this.chains.get(name);
    if (chain === undefined) {
      const strict = isFailClosedHookChain(name);
      chain = new HookChain<unknown>({
        name,
        ...this.hookChainOptions,
        ...(strict ? { rethrow: true } : {}),
        ...override,
      });
      this.chains.set(name, chain);
    }
    return chain as HookChain<I>;
  }

  /** 注册 hook 并返回幂等 disposer。 */
  addHook<I = unknown>(
    chainName: string,
    fn: HookFn<I>,
    priority?: number,
    name?: string,
    options?: HookAddOptions
  ): Disposer {
    const stop = this.chain<I>(chainName).add(fn, priority, name, options);
    return this.addDisposer(stop);
  }

  /** 把一个 disposer 纳入 LIFO 栈；返回与传入函数身份不同的幂等包装。 */
  addDisposer(dispose: () => void): Disposer {
    let active = true;
    const wrapped = (): void => {
      if (!active) return;
      active = false;
      dispose();
      const index = this.disposers.indexOf(wrapped);
      if (index >= 0) this.disposers.splice(index, 1);
    };
    this.disposers.push(wrapped);
    return wrapped;
  }

  /** 安装插件：调用 install() 并把返回的逆纳入 LIFO 栈。 */
  install(plugin: AgentPlugin): Disposer {
    const dispose = plugin.install();
    this.installed.push(plugin);
    const status: MutablePluginStatus = { plugin, status: "ACTIVE" };
    this.statuses.push(status);
    return this.addDisposer(() => {
      dispose();
      const index = this.installed.indexOf(plugin);
      if (index >= 0) this.installed.splice(index, 1);
      const statusIndex = this.statuses.indexOf(status);
      if (statusIndex >= 0) this.statuses.splice(statusIndex, 1);
    });
  }

  /** 宿主已自行调用 install() 时登记同一插件，使管理器状态与安装事务保持单一语义。 */
  trackInstall(plugin: AgentPlugin): Disposer {
    this.installed.push(plugin);
    const status: MutablePluginStatus = { plugin, status: "ACTIVE" };
    this.statuses.push(status);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const index = this.installed.indexOf(plugin);
      if (index >= 0) this.installed.splice(index, 1);
      const statusIndex = this.statuses.indexOf(status);
      if (statusIndex >= 0) this.statuses.splice(statusIndex, 1);
    };
  }

  /**
   * 插件贡献注册完毕后重算状态：仅把依赖环涉及的目标插件标为 FAILED，
   * 不撤销、不影响其他插件的 hook 链。
   */
  syncPluginStatus(plugin: AgentPlugin): PluginStatusRecord {
    const status = this.statuses.find((record) => record.plugin === plugin);
    if (status === undefined) throw new Error(`PLUGIN_NOT_INSTALLED: ${plugin.name}`);
    const cycles = this.cycleReport.filter((failure) =>
      failure.cycle.some((name) => name === plugin.name || name.startsWith(`${plugin.name}:`))
    );
    status.status = cycles.length > 0 ? "FAILED" : "ACTIVE";
    if (cycles.length > 0) status.reason = `HOOK_CYCLE: ${cycles[0]!.cycle.join(" -> ")}`;
    else delete status.reason;
    return { ...status };
  }


  /** 捕获当前所有链的活跃条目；在途调用据此执行，后续注册变化不改写旧快照。 */
  snapshot(): HookSnapshot {
    const result = new Map<string, readonly HookEntry<unknown>[]>();
    for (const [name, chain] of this.chains) result.set(name, chain.snapshot());
    return result;
  }

  /**
   * 运行命名链。配置关闭时只走 legacy；普通 hook 默认 no-throw，
   * failClosed 链或严格配置下错误上抛且绝不回退 legacy。
   */
  async run<I>(
    chainName: string,
    input: I,
    signal?: AbortSignal,
    options?: ManagerRunOptions
  ): Promise<I> {
    return this.runSnapshot(chainName, options?.snapshot ?? this.snapshot(), input, signal, options);
  }

  /** 对已捕获快照运行命名链，语义与 run 完全一致。 */
  async runSnapshot<I>(
    chainName: string,
    snapshot: HookSnapshot,
    input: I,
    signal?: AbortSignal,
    options?: ManagerRunOptions
  ): Promise<I> {
    const failClosed = options?.failClosed === true;
    try {
      const chain = this.chain<I>(chainName, failClosed ? { rethrow: true } : undefined);
      const result = await chain.runWith(
        (snapshot.get(chainName) ?? []) as readonly HookEntry<I>[],
        input,
        signal,
        { reverse: options?.reverse === true }
      );
      // 非严格命名的链若已被 no-throw 创建，failClosed 仍必须阻断（即便没有 in-chain throw）。
      if (failClosed && chain.lastFailures.length > 0) throw chain.lastFailures[0]!.error;
      return result;
    } catch (error) {
      // 工具流水线要求 fail-closed：hook 抛错一律上抛。
      throw error;
    }
  }

  /** 逐条目执行命名链（converter 等逐项发射场景），同样经过单一管理器。 */
  async runEach<I>(
    chainName: string,
    input: I,
    signal: AbortSignal | undefined,
    visit: (value: unknown, entry: HookEntry<I>) => void | Promise<void>,
    options?: { readonly snapshot?: HookSnapshot }
  ): Promise<void> {
    return this.runEachSnapshot(chainName, options?.snapshot ?? this.snapshot(), input, signal, visit);
  }

  async runEachSnapshot<I>(
    chainName: string,
    snapshot: HookSnapshot,
    input: I,
    signal: AbortSignal | undefined,
    visit: (value: unknown, entry: HookEntry<I>) => void | Promise<void>
  ): Promise<void> {
    await this.chain<I>(chainName).runEachWith(
      (snapshot.get(chainName) ?? []) as readonly HookEntry<I>[],
      input,
      signal,
      visit
    );
  }

  /** LIFO 撤销全部注册。 */
  disposeAll(): void {
    for (const dispose of [...this.disposers].reverse()) dispose();
  }

  clear(): void {
    this.disposeAll();
    this.chains.clear();
    this.installed.length = 0;
    this.statuses.length = 0;
  }

}

export function createAgentPluginManager(options?: AgentPluginManagerOptions): AgentPluginManager {
  return new AgentPluginManager(options);
}
