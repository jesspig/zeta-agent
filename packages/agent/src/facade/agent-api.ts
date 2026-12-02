import { createOtlpHttpExporter, redact, resolveLogSink } from "@zeta-agent/observability";
import { createDnsGate, createOutboundClient, isCriticalLayerDegraded } from "@zeta-agent/security";
import { projectCapabilities } from "../assembly/capability-probes";
import { createProviderStreamFn } from "../providers/dispatch";
import { drainLeases, toSnapshots } from "./lifecycle";
import { hotSwapPlugin, revertHotPlugin } from "./hot-swap";
import { providerToolSchemas, startRun } from "./run";
import { usageSummaryFrom } from "./transcript";
import type { AgentContext } from "./context";
import type { Agent } from "./types.agent";
import type { Receipt } from "../plugins/effects/durable";

/** Agent 对外门面：所有方法从共享上下文读取 per-agent 状态，保持原调用语义。 */
export function createAgentApi(ctx: AgentContext): Agent {
  return {
    prompt(text, signal) {
      if (typeof text !== "string") return Promise.reject(new Error("prompt: expected a string"));
      try {
        return startRun(ctx, text, signal);
      } catch (error) {
        return Promise.reject(error);
      }
    },
    continue(signal) {
      try {
        return startRun(ctx, undefined, signal);
      } catch (error) {
        return Promise.reject(error);
      }
    },
    steer: (message) => { ctx.inbox.steer(message); },
    followUp: (message) => { ctx.inbox.followUp(message); },
    inject: (message) => ctx.inbox.inject(message),
    setQueueMode: (mode) => ctx.inbox.setMode(mode),
    getQueueMode: () => ctx.inbox.getMode(),
    queueSize: (target) => ctx.inbox.size(target),
    // D11（延期）：框架 createCompactionListener 原语可用；facade 自动装配需要注入
    // surface/offloader 并补齐零回归测试，当前保持调用方自行订阅，按 O-03 延期。
    subscribe: (listener) => ctx.stream.subscribe(listener),
    get sessionStore() { return ctx.activeSessionStore; },
    attachSessionStore: (store) => ctx.rebindSessionStore(store),
    resumeSession: (frameId) => {
      const store = ctx.activeSessionStore;
      if (store === undefined) throw new Error("SESSION_STORE_REQUIRED: resume 需要已绑定 SessionStore");
      ctx.rebindSessionStore(store.resume(frameId));
    },
    async forkSession(fromId) {
      const store = ctx.activeSessionStore;
      if (store === undefined) throw new Error("SESSION_STORE_REQUIRED: fork 需要已绑定 SessionStore");
      const forked = await store.fork(fromId);
      ctx.rebindSessionStore(forked);
      return forked;
    },
    async truncateSession(frameId) {
      const store = ctx.activeSessionStore;
      if (store === undefined) throw new Error("SESSION_STORE_REQUIRED: truncate 需要已绑定 SessionStore");
      const truncated = await store.truncate(frameId);
      ctx.rebindSessionStore(truncated);
      return truncated;
    },
    get usageSummary() { return usageSummaryFrom(ctx.stream.getState().messages); },
    lastRunUsage: () => usageSummaryFrom(ctx.lastRunMessages),
    compaction: ctx.compaction,
    abort() {
      ctx.aborted = true;
      ctx.activeRun?.controller.abort();
    },
    reset() {
      if (ctx.activeRun !== undefined) throw new Error("ACTIVE_RUN: reset 必须等待当前 run 结束");
      ctx.generation += 1;
      ctx.aborted = false;
      ctx.activeSignal = undefined;
      ctx.lastTurnHadNativeTools = false;
      ctx.inbox.clear("nextTurn");
      ctx.inbox.clear("nextStep");
      ctx.inbox.clear("followUp");
      ctx.stream.reset();
      if (ctx.compaction !== undefined) {
        ctx.compaction.surface.restore({ entries: [], lineage: [] });
        ctx.persistedLineageCount = 0;
      }
    },
    waitForIdle: () => drainLeases(ctx),
    dispose() {
      if (ctx.disposal !== undefined) return ctx.disposal;
      ctx.disposal = (async () => {
        // 1) 停止新准入；2) abort 并 drain run/tool/listener；3) 撤销插件；4) 关闭审计。
        ctx.disposed = true;
        ctx.aborted = true;
        ctx.activeRun?.controller.abort("AGENT_DISPOSED");
        await ctx.toolLeases.close();
        await drainLeases(ctx);
        ctx.pluginManager.disposeAll();
        await ctx.contributionContext.fiber.remove();
        await ctx.contributionContext.context.dispose();
        for (const state of [...ctx.hotGenerations.values()]) {
          state.status = "RETIRING";
          ctx.retireIfIdle(state);
        }
        ctx.pluginProviderRegistration?.();
        ctx.pluginProviderRegistration = undefined;
        for (const stop of ctx.brokerRegistrations) stop();
        ctx.brokerRegistrations.length = 0;
        ctx.spanCollector?.dispose();
        await ctx.spanCollector?.flush();
        await ctx.spanPipeline?.shutdown();
        await ctx.spanSpool?.close();
        if (ctx.observedContext !== undefined) await ctx.observedContext.dispose();
        await ctx.closeAuditSink();
      })();
      return ctx.disposal;
    },
    closeAdmission() { ctx.disposed = true; },
    get disposed() { return ctx.disposed; },
    get activeLeaseCount() {
      return (ctx.activeRun === undefined ? 0 : 1) + ctx.toolLeases.activeCount;
    },
    decisionEnvelopes: () => Object.freeze([...ctx.decisions.values()]),
    hotSwapPlugin: (id, plugin) => hotSwapPlugin(ctx, id, plugin),
    revertHotPlugin: (generation) => revertHotPlugin(ctx, generation),
    get hotPluginGenerations() { return [...ctx.hotGenerations.values()].map((state) => state.handle); },
    ...ctx.api,
    api: ctx.api,
    tenantScope: ctx.tenantScope,
    emitEffect: (meta) => ctx.effectBridge.emit(meta),
    spans: () => ctx.spanCollector?.spans() ?? Object.freeze([]),
    resolveLogSink: (options) => resolveLogSink(options),
    observability: {
      export(exportOptions) {
        // opt-in：仅显式调用才装配真实 sink；重复调用幂等（保留首次 disposer）。
        if (ctx.observabilityExported) return () => {};
        if ((exportOptions.endpoint ?? "").length === 0) return () => {};
        ctx.observabilityExported = true;
        const endpoint = exportOptions.endpoint ?? "";
        const exporter = endpoint.length > 0
          ? createOtlpHttpExporter({
              endpoint,
              egress: ctx.egressPolicy,
              ...(ctx.egressResolver === undefined ? {} : { dns: createDnsGate(ctx.egressPolicy, ctx.egressResolver) }),
              ...(ctx.egressEnforcers.length === 0 ? {} : { enforcers: ctx.egressEnforcers }),
              ...(ctx.egressTransport === undefined ? {} : { transport: ctx.egressTransport }),
              ...(ctx.egressRequirePinnedAddress ? { requirePinnedAddress: true } : {}),
            })
          : undefined;
        // format=file 走本地 spool 投影；format=otlp 需 endpoint（缺失即降级 file，如实报告）。
        const resolution = resolveLogSink({
          endpoint,
          exporter: exporter ?? { export: () => ({ ok: true }) },
          file: {
            write: (message) => {
              // 默认脱敏：redact 显式 false 才直出（opt-out 需显式）。
              const text = exportOptions.redact === false
                ? message.message
                : redact(message.message, [{ match: /(?:api[_-]?key|token|secret|password|authorization)s*[:=]s*S+/gi, replace: "<redacted>" }]);
              ctx.logger.forFiber(message.fiberUid)[message.level](text);
            },
          },
        });
        void resolution.mode;
        return () => { ctx.observabilityExported = false; };
      },
      get installed() { return ctx.observabilityExported; },
    },
    logger: ctx.logger,
    async runTool(call) {
      if (ctx.disposed) throw new Error("AGENT_DISPOSED: dispose 后不再接受新 runTool");
      // 真实工具调用在 per-agent 观测 context 上生成 effect，effect 树经 bridge 转 span。
      const observedDisposer = ctx.observedContext?.effect(() => () => {}, `tool:${call.name}`);
      // 与模型工具共用同一受管 registry/context：同一 hooks、wrap、审计、effects/quota、
      // timeout 与 cleanup；runToolCall 只关掉事件 sink 与消息追加。
      let invoked = false;
      const stop = ctx.pipelineRegistry.registerTool(
        ctx.descriptorFor(
          { name: call.name, execute: () => call.execute() },
          {
            verify: async (toolSignal: AbortSignal | undefined) => {
              // commit 派发阶段已经完成安全边界检查，不再重复 backend.run。
              if (ctx.dispatchingEmission) return;
              if (isCriticalLayerDegraded(projectCapabilities(ctx.capabilityReports, ctx.securityBackend.capabilities()))) {
                throw new Error("CRITICAL_LAYER_DEGRADED");
              }
              if (toolSignal?.aborted === true) throw new Error("ABORTED");
              await ctx.securityBackend.run({ argv: [call.name] });
              invoked = true;
            },
          }
        )
      );
      // 先登记调用自己的工具，再捕获 scope：runTool 的本次调用必须命中自己的 descriptor。
      return ctx.withScope(async () => {
      try {
        const result = await ctx.activePipeline.runToolCall({
          id: `runTool-${++ctx.runToolSeq}`,
          tool: call.name,
          input: {},
        });
        if (result.isError === true || !invoked) {
          return {
            ok: false,
            reason: String(result.reason ?? "TOOL_FAILED"),
            ...(result.reconciliation === true ? { reconciliation: true } : {}),
          };
        }
        return { ok: true, value: result.output };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      } finally {
        stop();
        if (observedDisposer !== undefined) await observedDisposer();
      }
      });
    },
    get aborted() { return ctx.aborted; },
    get state() { return ctx.stream.getState(); },
    get toolNames() { return ctx.toolNamesSnapshot(); },
    toolDefinitions: ctx.toolDefinitions,
    assembly: ctx.assembly,
    assemblyProfile: ctx.assemblyProfile,
    capabilityReports: ctx.capabilityReports,
    capabilityDiagnostics: ctx.capabilityDiagnostics,
    get activeToolNames() { return ctx.activeToolNamesSnapshot(); },
    pluginInstallations: ctx.pluginInstallations,
    pluginReviews: ctx.pluginReviews,
    get pluginSections() { return toSnapshots(ctx, ctx.sectionRegistry, (value) => value.text); },
    get pluginWraps() { return toSnapshots(ctx, ctx.wrapRegistry); },
    get pluginTasks() { return toSnapshots(ctx, ctx.taskRegistry); },
    get pluginServices() { return toSnapshots(ctx, ctx.serviceRegistry); },
    get pluginGeneration() { return ctx.pluginGeneration; },
    resolveService(name, realm) {
      if (ctx.disposed) throw new Error("AGENT_DISPOSED: dispose 后不再解析 service");
      const frozen = ctx.dispatchScope.getStore()?.services.find(
        (slot) => slot.name === name && slot.realm === (realm ?? ctx.defaultRealm)
      );
      return frozen === undefined ? ctx.serviceRegistry.resolve(name, realm) : frozen.value;
    },
    async runTask(name, realm) {
      await ctx.taskRegistry.resolve(name, realm)?.();
    },
    providerToolSchemas: () => providerToolSchemas(ctx),
    get reasoningEffort() { return ctx.reasoningEffort; },
    setReasoningEffort(effort) { ctx.reasoningEffort = effort; },
    emissionReceipts() {
      return [...(ctx.durableEffects?.receipts() ?? []), ...ctx.failedEmissionReceipts] as Receipt[];
    },
    finalizeAudit(revision) {
      if (ctx.socketSink !== undefined) throw new Error("AUDIT_SOCKET_REQUIRES_ASYNC_FINALIZE");
      return ctx.localFinalization(revision);
    },
    async finalizeAuditAsync(revision) {
      if (ctx.socketSink === undefined) return ctx.localFinalization(revision);
      const state = ctx.socketSink.finalized(revision);
      const sealed = await ctx.socketSink.finalizeRemote(revision, state);
      const result = await ctx.socketSink.verifyRemote(revision);
      return {
        configured: true,
        finalized: result.finalized ?? state,
        entries: result.entries,
        verified: result.ok && sealed.ok,
      };
    },
    closeAudit: () => ctx.closeAuditSink(),
    createProviderStreamFn(config, fetchImpl) {
      // 注入 fetch 只能作为底层 transport；无论是否注入，都强制构造受策略约束的 OutboundClient。
      const outbound = config.outbound
        ?? createOutboundClient({
          egress: ctx.egressPolicy,
          fetch: fetchImpl ?? globalThis.fetch,
          ...(ctx.egressResolver === undefined ? {} : { dns: createDnsGate(ctx.egressPolicy, ctx.egressResolver) }),
          ...(ctx.egressEnforcers.length === 0 ? {} : { enforcers: ctx.egressEnforcers }),
          ...(ctx.egressTransport === undefined ? {} : { transport: ctx.egressTransport }),
          ...(ctx.egressRequirePinnedAddress ? { requirePinnedAddress: true } : {}),
        });
      return createProviderStreamFn(
        {
          ...config,
          outbound,
          ...(ctx.credentialVault !== undefined ? { credentialVault: ctx.credentialVault } : {}),
          ...(ctx.secretBroker !== undefined ? { secretBroker: ctx.secretBroker } : {}),
          ...(ctx.credentialBoundary !== undefined ? { credentialBoundary: ctx.credentialBoundary } : {}),
        },
        fetchImpl
      );
    },
    providerBroker: ctx.providerBroker,
    registerProvider(id, streamFn, registrationOptions) {
      if (ctx.providerBroker === undefined) throw new Error("PROVIDER_BROKER_REQUIRED: 未注入 providerBroker");
      const dispose = ctx.providerBroker.register(id, streamFn, registrationOptions);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        dispose();
      };
    },
    unregisterProvider(id) { ctx.providerBroker?.unregister(id); },
    setProviderRoutes(routes) { ctx.providerBroker?.setRoutes(routes); },
    setProviderFallback(providerIds) { ctx.providerBroker?.setFallback(providerIds); },
    setProvider(id) { ctx.providerId = id; },
    setModel(model) { ctx.modelRef = model; },
  };
}
