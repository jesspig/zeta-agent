import type { CoeffectKey, Component } from "./types";
import type { ComponentSpec, KeyOptions } from "./context-types";

export function defineKey<T = unknown>(namespace: string, name?: string, opts?: KeyOptions<T>): CoeffectKey<T>;
export function defineKey<T = unknown>(qualifiedName: string, opts?: KeyOptions<T>): CoeffectKey<T>;
export function defineKey<T = unknown>(
  namespace: string,
  nameOrOpts?: string | KeyOptions<T>,
  opts: KeyOptions<T> = {}
): CoeffectKey<T> {
  let name: string | undefined;
  let options: KeyOptions<T> = opts;
  if (typeof nameOrOpts === "object" && nameOrOpts !== null) {
    options = nameOrOpts;
  } else {
    name = nameOrOpts;
  }

  let ns = namespace;
  if (name === undefined) {
    const colon = ns.lastIndexOf(":");
    if (colon > 0) {
      name = ns.slice(colon + 1);
      ns = ns.slice(0, colon);
    } else {
      name = "";
    }
  }
  if (!ns.startsWith("@")) ns = `@${ns}`;
  const cleanName = name.replace(/^:+|:+$/g, "");
  const description = cleanName.length > 0 ? `${ns}:${cleanName}` : ns;

  return {
    namespace: ns,
    name: cleanName,
    symbol: Symbol(description),
    ...(options.operations === undefined ? {} : { operations: options.operations }),
    ...(options.commutative === true ? { commutative: true } : {}),
  };
}

export const VERSION_MISMATCH = "VERSION_MISMATCH";

export const CONTEXT_DISPOSED = "CONTEXT_DISPOSED";

export function acceptedVersion(accepts: Record<string, string>, key: CoeffectKey<any>): string | undefined {
  return accepts[key.symbol.description ?? key.name] ?? accepts[key.name];
}

export function defineComponent<
  P = unknown,
  D extends CoeffectKey<any>[] = CoeffectKey<any>[],
  R extends CoeffectKey<any>[] = CoeffectKey<any>[]
>(spec: ComponentSpec<P, D, R>): Component<P, D, R> {
  return {
    name: spec.name,
    version: spec.version,
    inject: (spec.inject ?? []) as D,
    provide: (spec.provide ?? []) as R,
    ...(spec.accepts === undefined ? {} : { accepts: spec.accepts }),
    apply: (ctx, config) => spec.apply(ctx, config),
  };
}
