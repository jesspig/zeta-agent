import type { Contract } from "./contract";
import type { AdmissionContext, AdmissionPolicy, ObjectOrigin, ObjectPrincipal } from "./admission";
import type { Reference } from "./reference";

export interface ObjectFactoryResult<T> {
  readonly value: T;
  readonly dispose?: () => void | Promise<void>;
}

export type ObjectFactoryResultLike<T> = T | ObjectFactoryResult<T>;

export interface FacetSelf {
  get<T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext): Promise<Reference<T>>;
  readonly principal?: ObjectPrincipal;
}

export type ObjectFactory<P, T> = (
  params: P,
  self: FacetSelf,
  context: AdmissionContext
) => ObjectFactoryResultLike<T> | Promise<ObjectFactoryResultLike<T>>;

export interface ServeOptions<P> {
  readonly id?: string;
  readonly realm?: symbol;
  readonly principal?: Pick<ObjectPrincipal, "userId" | "spaceId">;
  readonly origins?: readonly ObjectOrigin[];
  readonly admission?: AdmissionPolicy;
  readonly requires?: readonly Contract<any, any>[];
  readonly digest?: string;
  readonly version?: string;
}

export interface FacetHost<P extends ObjectPrincipal = ObjectPrincipal> {
  serve<T>(contract: Contract<any, any>, factory: ObjectFactory<any, T>, options?: ServeOptions<any>): void;
  references<T>(contract: Contract<any, any>): readonly Reference<T>[];
}

export interface Facet<P extends ObjectPrincipal = ObjectPrincipal> {
  readonly setup: (host: FacetHost<P>, self: FacetSelf) => void;
  readonly name?: string;
}

export interface FacetOptions {
  readonly name?: string;
}

export function defineFacet<P extends ObjectPrincipal = ObjectPrincipal>(
  setup: (host: FacetHost<P>, self: FacetSelf) => void,
  options: FacetOptions = {}
): Facet<P> {
  if (typeof setup !== "function") throw new Error("INVALID_FACET_SETUP");
  return Object.freeze({ setup, ...(options.name === undefined ? {} : { name: options.name }) });
}

export function isFactoryResult<T>(value: unknown): value is ObjectFactoryResult<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.prototype.hasOwnProperty.call(value, "value")
  );
}
