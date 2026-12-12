import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createContext, defineComponent, type ContextFiber } from "@zeta-agent/framework";
import {
  createPluginHotReloader,
  discoverHotReloadUnits,
  isolatedPluginContribution,
  type IsolatedUnitInstance,
  type PluginHotReloader,
} from "../plugins/hot-reload";
import type { PrincipalInput } from "@zeta-agent/capabilities";
import type { CapabilityReportMap } from "@zeta-agent/capabilities/probe";
import {
  createProfileBackend,
  resolveStructuredBackend,
  type AuditRecord,
  type BackendProfile,
  type StructuredExecutionBackend,
} from "@zeta-agent/security";
import {
  createAgent,
  type Agent,
  type AgentOptions,
  type AgentStreamFn,
  type HotPluginGeneration,
} from "../facade";
import {
  createProviderBroker,
  type ProviderBroker,
  type ProviderBrokerOptions,
  type ProviderRegistrationOptions,
} from "../providers/broker";
import { createResourceRegistry, type ResourceEntry, type ResourceRegistry } from "../resources/registry";
import { installResourcePlugin, type ResourcePluginHandle } from "../resources/plugin";
import { createTrustGate, type TrustGate } from "../resources/trust";
import { createJsonlSessionStore } from "../session/jsonl-store";
import { createSqliteSessionStore } from "../session/sqlite-store";
import type { SessionStore } from "../session/store";
import {
  createFileWorkspaceStore,
  type CompactionBudget,
  type CompactionEvent,
  type CompactionMode,
  type WorkspaceStore,
} from "@zeta-agent/agent-framework";
import {
  createTenantGovernance,
  type TenantGovernance,
  type TenantScope,
} from "../tenant/governance";
import { createExperienceStore } from "../tenant/experience";
import { resolveAssemblyProfile, type AssemblyProfile } from "./builtins";
import {
  createAssemblyManifest,
  type AssemblyManifest,
  type InstalledResource,
} from "./manifest";
import { createCapabilityProber } from "./capability-probes";
import { diagnoseCapabilities } from "./profile";
import { diagnoseProfilePolicy, policyForProfile } from "./profile-policy";
import {
  createRuntimeProtocol,
  createStoreSessionControl,
  type RuntimeProtocol,
} from "./protocol";
import { createSharedApproval } from "./control-plane";
import type { ApprovalBroker } from "../plugins/permissions/approval";

export interface DefaultRuntimeOptions {
  readonly streamFn?: AgentStreamFn;
  readonly allowedDirectories?: readonly string[];
  readonly profile?: string | AssemblyProfile;
  readonly backendProfile?: BackendProfile;
  readonly includeBuiltins?: boolean;
  readonly agentRoot?: string;
  readonly projectRoot?: string;
  readonly sessionId?: string;
  readonly sessionStore?: SessionStore;
  readonly sessionStorePath?: string;
  readonly sessionStoreBackend?: "jsonl" | "sqlite";
  readonly workspaceStorePath?: string;
  readonly compactionBudget?: CompactionBudget;
  readonly compactionMode?: CompactionMode;
  readonly compactionMaxOutputBytes?: number;
  /** 压缩进度回调；宿主据此把事件转发给界面。 */
  readonly compactionEmit?: (event: CompactionEvent) => void | Promise<void>;
  readonly permissionGate?: AgentOptions["permissionGate"];
  readonly approvalChannel?: AgentOptions["approvalChannel"];
  readonly egressPolicy?: AgentOptions["egressPolicy"];
  readonly durableEffects?: AgentOptions["durableEffects"];
  readonly auditSink?: AgentOptions["auditSink"];
  readonly auditTransport?: AgentOptions["auditTransport"];
  readonly auditEndpoint?: AgentOptions["auditEndpoint"];
  readonly auditToken?: AgentOptions["auditToken"];
  readonly principalInput?: PrincipalInput;
  readonly tenantGovernance?: TenantGovernance;
  readonly tokensPerTenant?: number;
  readonly hotReloadDirs?: readonly string[];
  readonly trustGate?: TrustGate;
  readonly providerBroker?: ProviderBroker;
  readonly providerRoutes?: ProviderBrokerOptions["routes"];
  readonly providerFallback?: ProviderBrokerOptions["fallback"];
  readonly providerRetry?: ProviderBrokerOptions["retry"];
  readonly providerObservers?: Pick<ProviderBrokerOptions, "onRoute" | "onPayload" | "onResponse" | "onProviderStreamEvent">;
  readonly providerRegistrations?: readonly {
    readonly id: string;
    readonly streamFn: AgentStreamFn;
    readonly options?: ProviderRegistrationOptions;
  }[];
  readonly provider?: string;
  readonly model?: string;
  readonly embeddedResources?: readonly ResourceEntry[];
  readonly capabilityReports?: CapabilityReportMap;
}

export interface DefaultRuntime {
  readonly agent: Agent;
  readonly manifest: AssemblyManifest;
  readonly protocol: RuntimeProtocol;
  readonly profile: AssemblyProfile;
  readonly resources: ResourceRegistry;
  readonly sessionStore: SessionStore | undefined;
  readonly workspaceStore: WorkspaceStore | undefined;
  readonly services: Readonly<Record<string, unknown>>;
  readonly rootFiber: ContextFiber;
  readonly tenantScope: TenantScope | undefined;
  readonly governance: TenantGovernance | undefined;
  readonly hotReload: PluginHotReloader | undefined;
  readonly providerBroker: ProviderBroker;
  readonly approval: ApprovalBroker;
  readonly backend: StructuredExecutionBackend;
  readonly capabilityReports: CapabilityReportMap;
  readonly resourceWatcher: ResourcePluginHandle | undefined;
  readonly trustGate: TrustGate;
  readonly trustAudit: readonly AuditRecord[];
  dispose(): Promise<void>;
}

export async function createDefaultRuntime(options: DefaultRuntimeOptions = {}): Promise<DefaultRuntime> {
  const profile = resolveAssemblyProfile(options.profile);
  const policy = policyForProfile(profile);
  const allowedDirectories = options.allowedDirectories ?? [process.cwd()];
  const agentRoot = options.agentRoot ?? join(process.cwd(), ".zeta-agent");
  const projectRoot = options.projectRoot ?? process.cwd();
  if (options.backendProfile !== undefined && options.backendProfile !== policy.backend) {
    throw new Error(
      `PROFILE_BACKEND_MISMATCH: ${profile} requires ${policy.backend}, got ${options.backendProfile}`
    );
  }
  const backendProfile: BackendProfile = policy.backend;
  const securityBackend = createProfileBackend(backendProfile, { allowedDirectories });
  const structuredBackend = resolveStructuredBackend(securityBackend, allowedDirectories);
  const capabilityReports = options.capabilityReports ?? createCapabilityProber({
    profile,
    capabilities: securityBackend.capabilities(),
    operations: structuredBackend.operations,
  }).probeAll();
  const diagnostics = [
    ...diagnoseCapabilities(profile, capabilityReports).filter((item) => item.id !== `profile:${profile}`),
    ...diagnoseProfilePolicy(profile, capabilityReports),
  ];

  const baseTrustGate = options.trustGate ?? createTrustGate();
  const trustAudit: AuditRecord[] = [];
  const recordTrustChange = (action: "authorize" | "revoke", root: string): void => {
    const record: AuditRecord = {
      ts: Date.now(),
      actor: "trust-gate",
      tenant: tenantScope === undefined
        ? "default"
        : `realm:${tenantScope.realm.description ?? "tenant"}`,
      pluginId: "zeta:trust-gate",
      toolName: action,
      argsDigest: `sha256:${createHash("sha256").update(root).digest("hex").slice(0, 16)}`,
      decision: action === "authorize" ? "allowed" : "revoked",
      resultDigest: `sha256:${createHash("sha256").update(JSON.stringify(baseTrustGate.trusted())).digest("hex").slice(0, 16)}`,
      causalId: `trust:${action}`,
    };
    trustAudit.push(record);
    options.auditSink?.append(record);
  };
  const trustGate: TrustGate = {
    isTrusted: (root) => baseTrustGate.isTrusted(root),
    authorize: (root) => {
      baseTrustGate.authorize(root);
      recordTrustChange("authorize", root);
    },
    revoke: (root) => {
      baseTrustGate.revoke(root);
      recordTrustChange("revoke", root);
    },
    trusted: () => baseTrustGate.trusted(),
  };

  const resources = createResourceRegistry({
    agentRoot,
    projectRoot,
    trust: trustGate,
    ...(options.embeddedResources === undefined ? {} : { embedded: options.embeddedResources }),
  });

  const installed = resources.discover().entries;
  const installedResources: readonly InstalledResource[] = installed.map((entry) => ({
    id: entry.id,
    type: entry.type,
    scope: entry.scope,
    relativePath: entry.relativePath,
  }));
  const manifest = createAssemblyManifest({
    profile,
    resources: installedResources,
    diagnostics,
  });

  const ownsGovernance =
    options.tenantGovernance === undefined &&
    (options.principalInput !== undefined || policy.tenantMode === "multi-tenant");
  const governance = options.tenantGovernance ?? (ownsGovernance
    ? createTenantGovernance({
        mode: policy.tenantMode,
        ...(policy.tenantMode === "multi-tenant"
          ? { createExperienceStore: () => createExperienceStore() }
          : {}),
        ...(options.tokensPerTenant === undefined ? {} : { tokensPerTenant: options.tokensPerTenant }),
      })
    : undefined);
  const tenantScope = governance?.resolve(options.principalInput ?? {});

  const sessionStorePath =
    options.sessionStorePath ?? (policy.persistentSession ? join(agentRoot, "session.jsonl") : undefined);
  if (sessionStorePath !== undefined) mkdirSync(dirname(sessionStorePath), { recursive: true });
  const sessionId =
    options.sessionId ??
    (sessionStorePath === undefined
      ? `zeta-${process.pid}`
      : `zeta:${createHash("sha256").update(sessionStorePath).digest("hex").slice(0, 16)}`);
  const explicitSessionStore = options.sessionStore ?? tenantScope?.sessionStore;
  const ownsSessionStore = explicitSessionStore === undefined && sessionStorePath !== undefined;
  const sessionStore =
    explicitSessionStore ??
    (sessionStorePath === undefined
      ? undefined
      : options.sessionStoreBackend === "sqlite"
        ? createSqliteSessionStore({ path: sessionStorePath, sessionId })
        : createJsonlSessionStore({ path: sessionStorePath, sessionId }));

  const providerBroker = options.providerBroker ?? createProviderBroker({
    ...(options.providerRoutes === undefined ? {} : { routes: options.providerRoutes }),
    ...(options.providerFallback === undefined ? {} : { fallback: options.providerFallback }),
    ...(options.providerRetry === undefined ? {} : { retry: options.providerRetry }),
    ...(options.providerObservers ?? {}),
  });
  for (const registration of options.providerRegistrations ?? []) {
    providerBroker.register(registration.id, registration.streamFn, registration.options);
  }

  const workspaceStore = options.workspaceStorePath === undefined
    ? undefined
    : createFileWorkspaceStore({ root: options.workspaceStorePath });
  const compactionEnabled = options.compactionBudget !== undefined || workspaceStore !== undefined;
  const compaction = compactionEnabled
    ? {
        budget: options.compactionBudget ?? { totalContextLimit: 128_000, compactionThreshold: 96_000 },
        ...(options.compactionMode === undefined ? {} : { mode: options.compactionMode }),
        ...(workspaceStore === undefined ? {} : { workspaceStore }),
        ...(options.compactionMaxOutputBytes === undefined ? {} : { maxOutputBytes: options.compactionMaxOutputBytes }),
        ...(options.compactionEmit === undefined ? {} : { emit: options.compactionEmit }),
      }
    : undefined;
  const approval = createSharedApproval(options.approvalChannel);
  const agent = createAgent({
    tenantScope,
    approvalBroker: approval,
    streamFn: options.streamFn,
    providerBroker,
    ...(compaction === undefined ? {} : { compaction }),
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    ...(options.model === undefined ? {} : { model: options.model }),
    allowedDirectories,
    includeBuiltins: options.includeBuiltins,
    securityBackend,
    structuredBackend,
    backendProfile,
    assemblyProfile: profile,
    capabilityReports,
    services: [...manifest.services, ...manifest.session],
    permissionGate: options.permissionGate,
    approvalChannel: options.approvalChannel,
    egressPolicy: options.egressPolicy,
    durableEffects: options.durableEffects,
    auditSink: options.auditSink,
    auditTransport: options.auditTransport,
    auditEndpoint: options.auditEndpoint,
    auditToken: options.auditToken,
    sessionStore,
  });

  const sessionControl = sessionStore === undefined
    ? undefined
    : createStoreSessionControl({
        store: sessionStore,
        agent,
        workspaceStore,
        ...(options.compactionMaxOutputBytes === undefined ? {} : { maxOutputBytes: options.compactionMaxOutputBytes }),
      });
  const protocol = createRuntimeProtocol(agent, sessionId, sessionControl);

  const ctx = createContext({ uid: `zeta:runtime:${sessionId}` });
  const rootFiber = ctx.use(
    defineComponent({
      name: "zeta:runtime",
      apply: () => () => {
      },
    })
  );
  await rootFiber.ready;

  const resourceWatcher = policy.resourceWatcher
    ? installResourcePlugin({ ctx, registry: resources, roots: [agentRoot, projectRoot] })
    : undefined;

  const hotReloadUnits =
    options.hotReloadDirs === undefined || options.hotReloadDirs.length === 0
      ? []
      : discoverHotReloadUnits(options.hotReloadDirs);
  const hotReload =
    hotReloadUnits.length === 0
      ? undefined
      : createPluginHotReloader<HotPluginGeneration>({
          ctx,
          parent: rootFiber,
          root: options.hotReloadDirs![0],
          units: hotReloadUnits,
          auto: true,
          trustReview: () => options.hotReloadDirs!.some((dir) => trustGate.isTrusted(dir)),
          applyPlugin: (unit, instance) => {
            const isolated = instance as IsolatedUnitInstance;
            if (isolated.plugin === undefined) return undefined;
            const data = isolated.value;
            if (typeof data !== "object" || data === null) return undefined;
            if (!Array.isArray((data as { contributions?: unknown }).contributions)) return undefined;
            const translated = isolatedPluginContribution(isolated, "hot-plugin");
            return agent.hotSwapPlugin(unit.id, translated);
          },
          revertPlugin: (_unit, applied) => agent.revertHotPlugin(applied),
        });
  if (hotReload !== undefined) await hotReload.install(hotReloadUnits);

  const services: Record<string, unknown> = {};
  for (const name of manifest.services) {
    if (name === "resources:watcher") {
      if (resourceWatcher === undefined) throw new Error("RESOURCE_WATCHER_UNAVAILABLE");
      services[name] = resourceWatcher;
    } else if (name === "session:control") {
      if (sessionControl === undefined) throw new Error("SESSION_CONTROL_UNAVAILABLE");
      services[name] = sessionControl;
    } else {
      services[name] = resources;
    }
  }
  for (const name of manifest.session) {
    services[name] = {
      state: () => agent.state,
      reset: () => agent.reset(),
      ...(sessionStore === undefined ? {} : { store: sessionStore }),
    };
  }

  let disposal: Promise<void> | undefined;

  return {
    agent,
    approval,
    manifest,
    protocol,
    profile,
    resources,
    sessionStore,
    workspaceStore,
    services,
    rootFiber,
    tenantScope,
    governance,
    hotReload,
    providerBroker,
    backend: securityBackend,
    capabilityReports,
    resourceWatcher,
    trustGate,
    trustAudit,
    dispose() {
      if (disposal !== undefined) return disposal;
      disposal = (async () => {
        agent.closeAdmission();
        resourceWatcher?.close();
        await hotReload?.close();
        await agent.dispose();
        await ctx.dispose();
        if (ownsSessionStore) sessionStore?.close();
        if (ownsGovernance) await governance?.dispose();
        securityBackend.dispose();
      })();
      return disposal;
    },
  };
}
