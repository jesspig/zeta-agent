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
  readonly context?: Context;
  readonly principal?: ObjectPrincipal;
  readonly realm?: symbol;
  readonly telemetry?: ObjectTelemetry;
  readonly onError?: (error: unknown, event: ObjectEvent) => void;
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
  serve<T>(contract: Contract<any, any>, factory: ObjectFactory<any, T>, options?: ServeOptions<any>): void;
  load(facets: readonly LoadedFacet[]): Promise<LoadReport>;
  get<T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext): Promise<Reference<T>>;
  hold<T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext): Promise<Reference<T>>;
  reload(facets?: readonly LoadedFacet[], options?: ReloadOptions): Promise<ReloadReport>;
  references<T>(contract: Contract<any, any>): readonly Reference<T>[];
  route(contract: Contract<any, any>, context?: AdmissionContext): AdmissionDecision;
  readonly telemetry: ObjectTelemetry;
  close(): Promise<void>;
}
