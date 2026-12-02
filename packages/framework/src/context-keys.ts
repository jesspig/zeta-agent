import type { CoeffectKey, Component, OperationSet } from "./types";
import type { ComponentSpec, KeyOptions } from "./context-types";

/**
 * 生成 `@scope/name:key` 形式的 coeffect 键。
 * `defineKey("@zeta-agent/tools", "registry")` 与 `defineKey("@zeta-agent/tools:registry")`
 * 均得到 symbol 描述 `@zeta-agent/tools:registry`。
 */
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

/** accepts 版本不匹配：fiber 进入 FAILED，不把错版本数据喂给消费者。 */
export const VERSION_MISMATCH = "VERSION_MISMATCH";

/** 已 disposed 的 context 再访问变更入口时的显式拒绝（不做 silent no-op）。 */
export const CONTEXT_DISPOSED = "CONTEXT_DISPOSED";

/** accepts 的键支持完整键描述（@scope:name）与短键名两种写法。 */
export function acceptedVersion(accepts: Record<string, string>, key: CoeffectKey<any>): string | undefined {
  return accepts[key.symbol.description ?? key.name] ?? accepts[key.name];
}

/** 声明式组件工厂：inject/provide 只做规格声明，apply 只产出 effect。 */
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
