import { defineComponent } from "../context";
import { assertAdmitted, decideAdmission, type AdmissionContext } from "./admission";
import type { Contract } from "./contract";
import { isFactoryResult, type FacetSelf } from "./facet";
import type { Reference } from "./reference";
import type { Attempt, HostRuntime, Instance, InternalConfig, ProviderDef } from "./host-internals";
import { mergeContext } from "./host-internals";

type Acquire = <T>(contract: Contract<any, any>, params?: unknown, context?: AdmissionContext) => Promise<Reference<T>>;

function startFiber<T>(runtime: HostRuntime, acquire: Acquire, attempt: Attempt<T>, instance: Instance): void {
    const { provider, callContext, params } = attempt;
    attempt.stateListeners.clear();
    const self: FacetSelf = {
      principal: callContext.principal,
      async get<D>(contract: Contract<any, any>, dependencyParams?: unknown, dependencyContext?: AdmissionContext) {
        return await acquire<D>(contract, dependencyParams, mergeContext(callContext, dependencyContext));
      },
    };
    const component = defineComponent<InternalConfig<T>>({
      name: `object:${provider.contract.name}`,
      version: provider.options.version ?? provider.contract.version,
      inject: [],
      provide: [],
      apply: async (_ctx, config) => {
        // factory 点再强制一次：即便调用方绕过 route，也不会为被拒身份产出值。
        assertAdmitted(decideAdmission(config.callContext, provider.options.admission));
        const result = await provider.factory(config.params, self, config.callContext);
        const value = isFactoryResult<T>(result) ? result.value : (result as T);
        const dispose = isFactoryResult<T>(result) ? result.dispose : undefined;
        config.attempt.value = value;
        return () => {
          if (dispose !== undefined) return dispose();
        };
      },
    });
    const fiber = runtime.context.use(component, { params, callContext, attempt });
    attempt.fiber = fiber;
    void fiber.ready.then(
      () => {
        if (fiber.state.kind === "FAILED") {
          runtime.setState(attempt, "failed", { error: fiber.state.error });
          runtime.errorEvent("get", fiber.state.error, provider.contract, attempt.generation, callContext.principal?.realm);
        } else if (fiber.state.kind === "ACTIVE") {
          runtime.setState(attempt, "live");
        }
      },
      (error: unknown) => {
        runtime.setState(attempt, "failed", { error });
        runtime.errorEvent("get", error, provider.contract, attempt.generation, callContext.principal?.realm);
      }
    );
    instance.current = attempt;
}

export function startAttempt<T>(
  runtime: HostRuntime,
  acquire: Acquire,
  instance: Instance,
  provider: ProviderDef<T>,
  callContext: AdmissionContext,
  generation: number
): Attempt<T> {
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const attempt: Attempt<T> = {
      generation,
      contract: provider.contract,
      params: instance.params,
      provider,
      callContext,
      ready,
      state: "loading",
      value: undefined,
      leases: new Set(),
      stateListeners: new Set(),
      depListeners: new Set(),
      retired: false,
      disposed: false,
      resolveReady,
    };

    const missing = (provider.options.requires ?? []).filter((contract) => !runtime.isLive(contract));
    if (missing.length > 0) {
      // park：依赖未就绪不启动 factory；依赖转 live 后自动重试，失败不保留半成品值。
      attempt.reason = `PARKED:${missing.map((contract) => contract.name).join(",")}`;
      runtime.emit({
        kind: "park",
        contract: provider.contract.name,
        generation,
        detail: attempt.reason,
      });
      let armed = true;
      const tryResume = () => {
        if (!armed || attempt.retired) return;
        if ((provider.options.requires ?? []).every((required) => runtime.isLive(required))) {
          armed = false;
          for (const detach of [...attempt.depListeners]) detach();
          startFiber(runtime, acquire, attempt, instance);
        }
      };
      for (const contract of missing) {
        const listeners = runtime.liveListeners.get(contract.fingerprint) ?? new Set<() => void>();
        listeners.add(tryResume);
        runtime.liveListeners.set(contract.fingerprint, listeners);
        attempt.depListeners.add(() => {
          listeners.delete(tryResume);
        });
      }
      attempt.stateListeners.add(tryResume);
      // 若依赖此刻其实已就绪（枚举竞态），直接启动。
      tryResume();
      return attempt;
    }

    startFiber(runtime, acquire, attempt, instance);
    return attempt;
}
