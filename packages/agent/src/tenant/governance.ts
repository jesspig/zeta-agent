import {
  createContext,
  createHost,
  type CoeffectKey,
  type Context,
  type Disposer,
  type Host,
  type JobRunner,
  type RolloutController,
  type Store,
} from "@zeta-agent/framework";
import {
  createPrincipalResolver,
  createQuotaService,
  hasOrigin,
  quotaKey,
  TENANT_ORIGIN_REQUIRED,
  type Principal,
  type PrincipalInput,
  type PrincipalResolver,
  type QuotaService,
} from "@zeta-agent/capabilities";
import { createExperienceStore, type ExperienceStore } from "../tenant/experience";
import type { DurableEffects } from "../plugins/effects/durable";
import type { SessionStore } from "../session/store";
import type { AgentStreamFn } from "../facade";

export type TenantGovernanceMode = "multi-tenant" | "single-tenant";

export interface TenantScope {
  readonly principal: Principal;
  readonly realm: symbol;
  readonly context: Context;
  readonly objectHost: Host;
  readonly objectStore: Store | undefined;
  readonly objectJobs: JobRunner | undefined;
  readonly objectRollout: RolloutController | undefined;
  readonly quota: QuotaService;
  readonly sessionStore: SessionStore | undefined;
  readonly durableEffects: DurableEffects | undefined;
  readonly streamFn: AgentStreamFn | undefined;
  readonly research: ExperienceStore;
  provide<T>(key: CoeffectKey<T>, value: T): Disposer;
  get<T>(key: CoeffectKey<T>): T;
  set<T>(key: CoeffectKey<T>, value: T): Disposer;
  on(name: string, listener: (payload: unknown) => void): Disposer;
  emit(name: string, payload?: unknown): void;
  notify(keys?: readonly CoeffectKey<any>[]): Promise<void>;
}

export interface TenantGovernanceOptions {
  readonly mode?: TenantGovernanceMode;
  readonly singleTenantSpaceId?: string;
  readonly singleTenantUserId?: string;
  readonly resolver?: PrincipalResolver;
  readonly tokensPerTenant?: number;
  readonly qpsPerTenant?: number;
  readonly quotaClock?: () => number;
  readonly toolCosts?: Readonly<Record<string, number>>;
  readonly createSessionStore?: (principal: Principal) => SessionStore | undefined;
  readonly createDurableEffects?: (principal: Principal) => DurableEffects | undefined;
  readonly createStreamFn?: (principal: Principal) => AgentStreamFn | undefined;
  readonly createExperienceStore?: (principal: Principal) => ExperienceStore;
  readonly createObjectStore?: (principal: Principal) => Store | undefined;
  readonly createObjectJobs?: (principal: Principal) => JobRunner | undefined;
  readonly createObjectRollout?: (principal: Principal) => RolloutController | undefined;
}

export interface TenantGovernance {
  resolve(input?: PrincipalInput): TenantScope;
  readonly scopes: ReadonlyMap<symbol, TenantScope>;
  notify(realm: symbol, keys?: readonly CoeffectKey<any>[]): Promise<void>;
  disposeRealm(realm: symbol): Promise<void>;
  dispose(): Promise<void>;
}

let contextSeed = 0;

async function disposeScope(scope: TenantScope): Promise<void> {
  scope.sessionStore?.close();
  await scope.objectJobs?.close();
  await scope.objectStore?.close();
  await scope.objectRollout?.close();
  await scope.objectHost.close();
  await scope.context.dispose();
}

export function createTenantGovernance(options: TenantGovernanceOptions = {}): TenantGovernance {
  const mode: TenantGovernanceMode = options.mode ?? "multi-tenant";
  const singleTenant = mode === "single-tenant";
  const resolver =
    options.resolver ??
    createPrincipalResolver(
      singleTenant
        ? {
            requireOrigin: false,
            defaultSpaceId: options.singleTenantSpaceId ?? "default",
            defaultUserId: options.singleTenantUserId ?? "system",
          }
        : {}
    );
  const researchFactory =
    options.createExperienceStore ?? (singleTenant ? () => createExperienceStore() : undefined);
  const scopes = new Map<symbol, TenantScope>();
  let disposed = false;

  function build(principal: Principal): TenantScope {
    if (researchFactory === undefined) {
      throw new Error("TENANT_FACTORY_REQUIRED: createExperienceStore");
    }
    const context = createContext({
      uid: `tenant:${principal.spaceId}:${++contextSeed}`,
      realm: principal.realm,
    });
    const objectHost = createHost({
      context,
      principal: { userId: principal.userId, spaceId: principal.spaceId, realm: principal.realm },
      realm: principal.realm,
    });
    const quota = createQuotaService({
      tokens: options.tokensPerTenant ?? 100,
      ...(options.toolCosts === undefined ? {} : { toolCosts: options.toolCosts }),
      ...(options.qpsPerTenant === undefined ? {} : { qps: options.qpsPerTenant }),
      ...(options.quotaClock === undefined ? {} : { clock: options.quotaClock }),
    });
    context.provide(quotaKey, quota);
    const sessionStore = options.createSessionStore?.(principal);
    const durableEffects = options.createDurableEffects?.(principal);
    const streamFn = options.createStreamFn?.(principal);
    const research = researchFactory(principal);
    const objectStore = options.createObjectStore?.(principal);
    const objectJobs = options.createObjectJobs?.(principal);
    const objectRollout = options.createObjectRollout?.(principal);
    return {
      principal,
      realm: principal.realm,
      context,
      objectHost,
      objectStore,
      objectJobs,
      objectRollout,
      quota,
      sessionStore,
      durableEffects,
      streamFn,
      research,
      provide: (key, value) => context.provide(key, value),
      get: (key) => context.get(key),
      set: (key, value) => context.set(key, value),
      on: (name, listener) => context.on(name, listener),
      emit: (name, payload) => context.emit(name, payload),
      notify: (keys) => context.notify(keys),
    };
  }

  function resolve(input: PrincipalInput = {}): TenantScope {
    if (disposed) throw new Error("TENANT_GOVERNANCE_DISPOSED");
    if (!singleTenant && !hasOrigin(input)) throw new Error(TENANT_ORIGIN_REQUIRED);
    const principal = resolver(input);
    if (!hasOrigin(principal)) throw new Error(TENANT_ORIGIN_REQUIRED);
    const existing = scopes.get(principal.realm);
    if (existing !== undefined) {
      if (existing.principal.userId !== principal.userId) throw new Error("TENANT_PRINCIPAL_MISMATCH");
      return existing;
    }
    const scope = build(principal);
    scopes.set(principal.realm, scope);
    return scope;
  }

  return {
    resolve,
    scopes,
    async notify(realm, keys) {
      const scope = scopes.get(realm);
      if (scope === undefined) throw new Error("REALM_SCOPE_MISSING");
      await scope.context.notify(keys);
    },
    async disposeRealm(realm) {
      const scope = scopes.get(realm);
      if (scope === undefined) return;
      scopes.delete(realm);
      await disposeScope(scope);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const all = [...scopes.values()];
      scopes.clear();
      await Promise.all(all.map(disposeScope));
    },
  };
}
