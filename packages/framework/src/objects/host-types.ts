import type { Context } from "../context";
import type { AdmissionContext, AdmissionDecision, ObjectPrincipal } from "./admission";
import type { Contract } from "./contract";
import type { Facet, ObjectFactory, ServeOptions } from "./facet";
import type { Reference } from "./reference";
import type { ObjectEvent, ObjectTelemetry } from "./telemetry";

export interface LoadedFacet {
  readonly name: string;
  readonly facet: Facet<any>;
}

export interface HostOptions {
  /** 复用 T-05  fiber 系统；缺省自建一个 context。 */
  readonly context?: Context;
  readonly principal?: ObjectPrincipal;
  readonly realm?: symbol;
  readonly telemetry?: ObjectTelemetry;
  readonly onError?: (error: unknown, event: ObjectEvent) => void;
  /** 新调用等待新代码的上限（ms）。 */
  readonly reloadDrainTimeoutMs?: number;
}

export interface LoadReport {
  readonly loaded: string[];
}

export interface ReloadOptions {
  readonly drainTimeoutMs?: number;
}

export interface ReloadReport {
  readonly restarted: string[];
  readonly retried: string[];
  readonly ended: string[];
  readonly parked: string[];
  readonly failed: string[];
}

export interface Host {
  /** 直接声明 provider（等价于在 facet setup 内调用 host.serve）。 */
  serve<T>(contract: Contract<any, any>, factory: ObjectFactory<any, T>, options?: ServeOptions<any>): void;
  load(facets: readonly LoadedFacet[]): Promise<LoadReport>;
  /** 取得对象引用：先 admission，再 route，最后绑定当前 attempt。 */
  get<T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext): Promise<Reference<T>>;
  /** 与 get 相同，但显式持有（用于常驻消费点）。 */
  hold<T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext): Promise<Reference<T>>;
  reload(facets?: readonly LoadedFacet[], options?: ReloadOptions): Promise<ReloadReport>;
  references<T>(contract: Contract<any, any>): readonly Reference<T>[];
  /** route 门禁：realm/origin/grant 在路由点强制。 */
  route(contract: Contract<any, any>, context?: AdmissionContext): AdmissionDecision;
  readonly telemetry: ObjectTelemetry;
  close(): Promise<void>;
}
