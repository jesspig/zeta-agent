import type { CoeffectKey, Component, Disposer, Effect, FiberContext, LifecycleState, OperationSet, ProvideOptions } from "./types";

/** defineKey 的可选元数据（operations 为观察等价所需操作，commutative 为 provider 的义务）。 */
export interface KeyOptions<T> {
  readonly operations?: OperationSet<T>;
  readonly commutative?: boolean;
}

export interface ComponentSpec<
  P,
  D extends CoeffectKey<any>[] = CoeffectKey<any>[],
  R extends CoeffectKey<any>[] = CoeffectKey<any>[]
> {
  readonly name: string;
  readonly version?: string;
  readonly inject?: D;
  readonly provide?: R;
  readonly accepts?: Record<string, string>;
  readonly apply: (ctx: FiberContext, config: P) => Effect | Promise<Effect>;
}

export interface Registry<C, V> {
  readonly name: string;
  readonly version?: number;
  /** 贡献归属的 realm；不同 realm 的 registry 身份独立。 */
  readonly realm?: symbol;
  readonly contributions: C[];
  readonly compose: (items: C[]) => V;
  readonly fallback: V;
  /** compose 与 watcher 的失败被隔离在此，不向调用方抛出。 */
  readonly errors: readonly unknown[];
  watch(listener: (registry: Registry<C, V>) => void): Disposer;
}

export interface RegistryOptions<C, V> {
  readonly version?: number;
  readonly realm?: symbol;
  /** 必须同步、纯净，且总有回退值。 */
  readonly compose: (items: C[]) => V;
  readonly fallback?: V;
  /** 提供时按 compare 稳定排序；缺省保持注册顺序。 */
  readonly compare?: (left: C, right: C) => number;
}

/** use 返回的 fiber 句柄（不暴露 cordis 内部 Fiber 类型）。 */
export interface ContextFiber {
  readonly uid: string;
  readonly state: LifecycleState;
  /** 首次加载完成；若当时依赖未齐备，state 可能是 PENDING，随后由 notify 驱动。 */
  readonly ready: Promise<void>;
  /** 同 fiber 原地更新；显式 config 覆盖装配配置，revision 递增。 */
  update<P>(config?: P): Promise<void>;
  /** 完全去活的 barrier：reconcile 等待该 Promise 后才允许 insert 同名替换。 */
  remove(): Promise<void>;
  /** 原地更新序号，与 uid 身份无关。 */
  readonly revision: number;
}

/** facade 统一上下文：cordis 的 effect/coeffect/fiber 语义的单一入口。 */
export interface Context extends FiberContext {
  readonly uid: string;
  /** 本 context 绑定的隔离域；派生 realm 与根/兄弟 realm 身份不同。 */
  readonly realm: symbol;
  use<P>(component: Component<P>, config?: P): ContextFiber;
  on(name: string, listener: (payload: unknown) => void): Disposer;
  emit(name: string, payload?: unknown): void;
  notify(keys?: readonly CoeffectKey<any>[]): Promise<void>;
  readonly dispose: Disposer;
  /** Proxy 门禁：symbol 属性按 committed view 解析，未声明访问抛 UNDECLARED_ACCESS。 */
  readonly proxy: <T extends object>() => T;
}
