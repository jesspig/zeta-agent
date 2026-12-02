import type { AdmissionContext, AdmissionDecision, AdmissionPolicy, ObjectOrigin } from "./admission";
import { AdmissionError, decideAdmission } from "./admission";
import { assertContract, type Contract } from "./contract";
import type { FacetHost, FacetSelf, ObjectFactory, ServeOptions } from "./facet";
import type { Reference } from "./reference";
import type { ObjectEvent } from "./telemetry";
import { ObjectTimeoutError } from "./telemetry";
import { startAttempt } from "./host-fibers";
import { baseContext, createRuntime, mergeContext } from "./host-internals";
import type { HostRuntime, Instance, ProviderDef } from "./host-internals";
import type { Host, HostOptions, LoadedFacet, LoadReport, ReloadOptions, ReloadReport } from "./host-types";

export function createHost(options: HostOptions = {}): Host {
  const runtime: HostRuntime = createRuntime(options);
  const { context, telemetry, drainMs, providers, instances } = runtime;

  function route(contract: Contract<any, any>, context: AdmissionContext = {}): AdmissionDecision {
    assertContract(contract);
    if (runtime.closed) return { kind: "deny", reason: "GRANT_REVOKED", detail: "HOST_CLOSED" };
    const provider = providers.get(contract.fingerprint);
    if (provider === undefined) return { kind: "deny", reason: "RESOURCE_FORBIDDEN", detail: "NO_PROVIDER" };
    const owner = baseContext(runtime.options, context.principal);
    const joined = mergeContext(owner, context);
    const options2 = provider.options;
    if (options2.realm !== undefined && joined.principal?.realm !== options2.realm) {
      return { kind: "deny", reason: "REALM_MISMATCH", detail: options2.realm.toString() };
    }
    if (
      options2.principal !== undefined &&
      (joined.principal === undefined ||
        joined.principal.userId !== options2.principal.userId ||
        joined.principal.spaceId !== options2.principal.spaceId)
    ) {
      return { kind: "deny", reason: "PRINCIPAL_MISMATCH" };
    }
    if (
      options2.origins !== undefined &&
      joined.origin !== undefined &&
      !options2.origins.some((rule: ObjectOrigin) =>
        rule.host === joined.origin?.host && rule.kind === joined.origin?.kind
      )
    ) {
      return { kind: "deny", reason: "ORIGIN_FORBIDDEN" };
    }
    return decideAdmission(
      {
        ...joined,
        resource: contract.name,
        action: context.action ?? "get",
      },
      options2.admission as AdmissionPolicy | undefined
    );
  }

  async function acquire<T>(
    contract: Contract<any, any>,
    params: unknown = undefined,
    context: AdmissionContext = {}
  ): Promise<Reference<T>> {
    assertContract(contract);
    if (runtime.closed) {
      return runtime.bind(runtime.synthetic<T>("ended", contract, 0, { reason: "HOST_CLOSED" }), "get");
    }
    const decision = route(contract, context);
    if (decision.kind === "deny") {
      // admission 拒绝：不创建 instance、不调用 factory、不保留任何值。
      runtime.emit({
        kind: "admission",
        contract: contract.name,
        errorClass: "ADMISSION",
        detail: decision.reason,
        ...(context.principal === undefined ? {} : { principal: context.principal.userId }),
      });
      return runtime.bind(runtime.synthetic<T>("denied", contract, 0, {
        reason: decision.reason,
        error: new AdmissionError(decision.reason, decision.detail),
      }), "get");
    }

    const key = runtime.instanceKey(contract, params);
    let instance = instances.get(key);
    if (instance === undefined) {
      const provider = providers.get(contract.fingerprint)!;
      const callContext = mergeContext(baseContext(runtime.options, context.principal), context);
      instance = {
        key,
        contract,
        params,
        current: runtime.synthetic<T>("loading", contract, runtime.generation.value + 1),
        retired: new Set(),
        gate: null,
        releaseGate: null,
      };
      instances.set(key, instance);
      const attempt = startAttempt(runtime, acquire, instance, provider, callContext, ++runtime.generation.value);
      instance.current = attempt;
      runtime.emit({ kind: "load", contract: contract.name, generation: attempt.generation });
    } else {
      try {
        await runtime.waitGate(instance, drainMs);
      } catch (error) {
        return runtime.bind(runtime.synthetic<T>("failed", contract, instance.current.generation, {
          error,
          reason: error instanceof ObjectTimeoutError ? "TIMEOUT" : "LIFECYCLE",
        }), "get");
      }
      if (runtime.closed) return runtime.bind(runtime.synthetic<T>("ended", contract, instance.current.generation, { reason: "HOST_CLOSED" }), "get");
    }
    return runtime.bind<T>(instance.current, "get");
  }

  function serve<T>(
    contract: Contract<any, any>,
    factory: ObjectFactory<any, T>,
    options2: ServeOptions<any> = {},
    facetName = "host"
  ): void {
    assertContract(contract);
    if (typeof factory !== "function") throw new Error("INVALID_OBJECT_FACTORY");
    if (runtime.closed) throw new Error("HOST_CLOSED");
    const existing = providers.get(contract.fingerprint);
    if (existing !== undefined) throw new Error(`PROVIDER_DUPLICATE: ${contract.name}`);
    const provider: ProviderDef<T> = {
      contract,
      factory,
      options: options2,
      facetName,
      codeKey: options2.digest ?? `${facetName}:${options2.version ?? ""}:${runtime.factoryRef(factory)}`,
    };
    providers.set(contract.fingerprint, provider);
    runtime.emit({ kind: "serve", contract: contract.name });
  }

  function runSetup(facets: readonly LoadedFacet[], target: Map<string, ProviderDef<any>>): LoadReport {
    const loaded: string[] = [];
    const hostView: FacetHost<any> = {
      serve<T>(contract: Contract<any, any>, factory: ObjectFactory<any, T>, options2?: ServeOptions<any>) {
        assertContract(contract);
        if (typeof factory !== "function") throw new Error("INVALID_OBJECT_FACTORY");
        if (target.has(contract.fingerprint)) throw new Error(`PROVIDER_DUPLICATE: ${contract.name}`);
        target.set(contract.fingerprint, {
          contract,
          factory,
          options: options2 ?? {},
          facetName: "facet",
          codeKey: `${options2?.digest ?? ""}:${options2?.version ?? ""}:${runtime.factoryRef(factory)}`,
        });
        runtime.emit({ kind: "serve", contract: contract.name });
      },
      references<T>(contract: Contract<any, any>) {
        return references<T>(contract);
      },
    };
    const self: FacetSelf = {
      async get<T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext) {
        return await acquire<T>(contract, params, context);
      },
    };
    for (const loadedFacet of facets) {
      if (typeof loadedFacet?.facet?.setup !== "function") throw new Error("INVALID_FACET");
      loadedFacet.facet.setup(hostView, self);
      loaded.push(loadedFacet.name);
    }
    return { loaded };
  }

  function references<T>(contract: Contract<any, any>): readonly Reference<T>[] {
    assertContract(contract);
    const result: Reference<T>[] = [];
    for (const instance of instances.values()) {
      if (instance.current.contract.fingerprint !== contract.fingerprint) continue;
      for (const lease of instance.current.leases) {
        if (!lease.released) result.push(lease.reference as Reference<T>);
      }
    }
    return result;
  }

  async function reload(facets?: readonly LoadedFacet[], options2: ReloadOptions = {}): Promise<ReloadReport> {
    if (runtime.closed) throw new Error("HOST_CLOSED");
    const report: ReloadReport = { restarted: [], retried: [], ended: [], parked: [], failed: [] };
    const staged = new Map<string, ProviderDef<any>>(providers);
    if (facets !== undefined) {
      staged.clear();
      runSetup(facets, staged);
    }

    for (const instance of [...instances.values()]) {
      const next = staged.get(instance.contract.fingerprint);
      const previous = instance.current;

      if (next === undefined) {
        // 代码撤销：旧 attempt 保留给在途调用，release 后回收；新调用得到 ended。
        const gate = runtime.deferredGate(instance);
        previous.retired = true;
        instance.retired.add(previous);
        runtime.maybeDispose(previous);
        runtime.setState(previous, "ended");
        instance.current = runtime.synthetic("ended", instance.contract, previous.generation, { reason: "PROVIDER_REMOVED" });
        gate.release();
        runtime.emit({ kind: "end", contract: instance.contract.name, generation: previous.generation });
        report.ended.push(instance.key);
        continue;
      }

      const unchanged = previous.provider !== undefined && previous.provider.codeKey === next.codeKey && previous.state === "live";
      if (unchanged) continue; // digest 相同复用同一对象，不重启

      const isRetry = previous.state === "failed";
      const gate = runtime.deferredGate(instance);
      previous.retired = true;
      instance.retired.add(previous);

      const attempt = startAttempt(runtime, acquire, instance, next, previous.callContext, ++runtime.generation.value);
      await attempt.ready;
      instance.current = attempt;
      gate.release();
      if (attempt.state === "live") {
        runtime.maybeDispose(previous);
        runtime.emit({
          kind: isRetry ? "retry" : "restart",
          contract: instance.contract.name,
          generation: attempt.generation,
        });
        (isRetry ? report.retried : report.restarted).push(instance.key);
      } else if (attempt.state === "loading") {
        report.parked.push(instance.key);
      } else {
        // closure rule：新代码失败 → 保留旧代码继续服务，不把半成品值喂给新调用。
        instance.current = previous;
        previous.retired = false;
        instance.retired.delete(previous);
        report.failed.push(instance.key);
        runtime.errorEvent("reload", attempt.error, instance.contract, attempt.generation, previous.callContext.principal?.realm);
        if (previous.leases.size === 0 && previous.fiber !== undefined) runtime.maybeDispose(previous);
        // 失败的候选 attempt 没有引用方，回收其 fiber，不残留 FAILED 实例。
        if (attempt.fiber !== undefined) void attempt.fiber.remove();
      }
    }

    providers.clear();
    for (const [fingerprint, provider] of staged) providers.set(fingerprint, provider);
    void options2;
    return report;
  }

  async function close(): Promise<void> {
    if (runtime.closed) return;
    runtime.markClosed();
    for (const instance of instances.values()) {
      const current = instance.current;
      current.retired = true;
      runtime.setState(current, "ended");
      if (current.fiber !== undefined) void current.fiber.remove();
      instance.releaseGate?.();
    }
    if (runtime.ownContext) await runtime.context.dispose();
  }

  return {
    serve,
    async load(facets) {
      if (runtime.closed) throw new Error("HOST_CLOSED");
      const report = runSetup(facets, providers);
      runtime.emit({ kind: "load", detail: report.loaded.join(",") });
      return report;
    },
    get: acquire,
    hold: async <T>(contract: Contract<any, any>, params?: unknown, context2?: AdmissionContext) => {
      const reference = await acquire<T>(contract, params, context2);
      runtime.emit({ kind: "hold", ...(contract === undefined ? {} : { contract: contract.name }) });
      return reference;
    },
    reload,
    references,
    route,
    telemetry,
    close,
  };
}
