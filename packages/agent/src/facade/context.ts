/**
 * 显式装配上下文：把 createAgent 中原本互相引用的闭包变量集中为可传递对象。
 * 后续职责模块只依赖该上下文，不再依赖隐式初始化顺序。
 */
export interface AgentContext {
  readonly allowedDirectories: readonly string[];
  readonly backendProfile: string;
  readonly assemblyProfile: string;
  readonly permissionStage: string;
  readonly emissionPolicy: string;
  readonly egressPolicy: unknown;
  readonly tenantScope?: unknown;
}
