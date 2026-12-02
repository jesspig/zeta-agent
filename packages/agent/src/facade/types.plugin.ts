import type {
  AgentEvent,
  AgentPlugin,
  AgentPluginApi,
  HookChain,
  PluginMetadata,
  PluginStatus,
} from "@zeta-agent/agent-framework";
import type { Disposer, ExtensionReview } from "@zeta-agent/framework";

// 插件管线归位到 agent-framework；类型重导出不进入运行时导出面，保持旧路径零回归。
export type {
  AgentPlugin,
  AgentPluginManager,
  HookChain,
  CompatExtensionApi,
  DurableExtensionSpec,
  PluginContribution,
  PluginTool,
} from "@zeta-agent/agent-framework";
export { defineCompatExtension, defineDurableExtension } from "@zeta-agent/agent-framework";

export interface WrapRegistrationOptions extends PluginMetadata {
  readonly handler?: (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>;
}

export interface TaskRegistrationOptions extends PluginMetadata {
  readonly handler?: () => void | Promise<void>;
}

/** 贡献在真实注册入口中的投影，供宿主观察与测试。 */
export interface ContributionSnapshot {
  readonly name: string;
  readonly text: string | undefined;
  readonly value: unknown;
  readonly order: number;
  readonly realm: symbol;
  readonly replaceable: boolean;
  readonly required: boolean;
  readonly generation: number;
}

/** install() 原样 disposer 与审查结论一并留档。 */
export interface PluginInstallation {
  readonly plugin: AgentPlugin;
  readonly generation: number;
  readonly dispose: Disposer;
  readonly realm: symbol;
  readonly review: ExtensionReview;
  /** 依赖环只把目标插件标为 FAILED，其他插件保持 ACTIVE。 */
  status: PluginStatus;
}

export interface PluginReviewRecord {
  readonly plugin: AgentPlugin;
  readonly review: ExtensionReview;
}

export interface PluginApiSurface extends AgentPluginApi {
  /** 按 LIFO 撤销所有经 api 注册的贡献（含兼容门面贡献的 hook）。 */
  disposeAll(): void;
  /**
   * 把外部 disposer（例如 permission gate 的 declareTools / addBeforeToolCall
   * 返回值）纳入 facade 的生命周期撤销栈；返回幂等 disposer，按 LIFO 撤销。
   */
  trackDisposer(dispose: () => void): Disposer;
  /**
   * 声明插件贡献的发射工具名（引用计数，多次声明独立撤销）；与 options.emissionTools
   * 合并后由 facade 的 withhold/durable 路径统一派发，插件不另开副作用直通路径。
   */
  declareEmissionTools(names: readonly string[]): Disposer;
  /** section 贡献进入系统提示词，按 order 排序、按 realm 隔离。 */
  addSection(text: string, options?: PluginMetadata): Disposer;
  /** wrap 贡献进入工具执行链，handler 在工具调用前后被调用。 */
  addWrap(name: string, options?: WrapRegistrationOptions): Disposer;
  /** task 贡献在 agent_start 作为后台作业执行，可按需手动 runTask。 */
  addTask(name: string, options?: TaskRegistrationOptions): Disposer;
  /** service 贡献进入服务注册表，可由 resolveService 解析。 */
  addService(name: string, value?: unknown, options?: PluginMetadata): Disposer;
}

/** HMR 安装的一个插件世代：持有自己的贡献 disposer，按在途 lease 精确撤销。 */
export interface HotPluginGeneration {
  readonly id: string;
  readonly generation: number;
  readonly plugin: AgentPlugin;
  readonly superseded: AgentPlugin | undefined;
  readonly status: "ACTIVE" | "RETIRING" | "DISPOSED";
  readonly inFlight: number;
  readonly disposeCount: number;
  /** 幂等；重复调用不增加 disposeCount。 */
  dispose(): void;
}
