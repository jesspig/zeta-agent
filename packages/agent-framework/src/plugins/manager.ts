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

export const FAIL_CLOSED_HOOK_CHAINS: readonly string[] = Object.freeze([
  "beforeToolCall",
  "afterToolCall",
  "toolPermission",
]);

export function isFailClosedHookChain(name: string): boolean {
  return FAIL_CLOSED_HOOK_CHAINS.includes(name) || name.startsWith("security:") || name.startsWith("legacy:security:");
}

export type PluginStatus = "ACTIVE" | "FAILED";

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
  readonly snapshot?: HookSnapshot;
}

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

  get cycleReport(): readonly HookCycleFailure[] {
    return [...this.chains.values()].flatMap((chain) => chain.cycles);
  }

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


  snapshot(): HookSnapshot {
    const result = new Map<string, readonly HookEntry<unknown>[]>();
    for (const [name, chain] of this.chains) result.set(name, chain.snapshot());
    return result;
  }

  async run<I>(
    chainName: string,
    input: I,
    signal?: AbortSignal,
    options?: ManagerRunOptions
  ): Promise<I> {
    return this.runSnapshot(chainName, options?.snapshot ?? this.snapshot(), input, signal, options);
  }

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
      if (failClosed && chain.lastFailures.length > 0) throw chain.lastFailures[0]!.error;
      return result;
    } catch (error) {
      throw error;
    }
  }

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
