import type { Disposer } from "@zeta-agent/framework";
import type {
  AgentPluginApi,
  AgentTool,
  Capabilities,
  CoreContextLike,
  EffectMeta,
  EventBus,
  RedactRule,
  StreamFn,
} from "../types";
import { AgentPluginManager, type PluginPipelineConfig } from "../plugins/manager";
import { createContributionHost, type ContributionHost } from "../plugins/contribution-host";
import { DEFAULT_PLUGIN_REALM } from "../plugins/registry";
import type { AgentPlugin } from "../plugins/types";
import type { CoeffectKey, Effect } from "@zeta-agent/framework";
import {
  createEventStream,
  type AgentEvent,
  type AgentListener,
  type AgentMessage,
  type AgentState,
  type EventStream,
  type UsageSnapshot,
} from "./agent";
import { createInbox, type Inbox, type InboxMessage, type QueueMode, type QueueTarget } from "./inbox";
import {
  asNextTurnUpdate,
  runLoop,
  type AssistantResult,
  type LastTurn,
  type LoopDecision,
  type LoopRuntime,
  type NextTurnUpdate,
  type SourcePollPhase,
  type ToolCall,
} from "./loop";
import { createToolPipeline, createToolRegistry } from "../tools/pipeline";

const UNSUPPORTED_CAPABILITIES: Capabilities = Object.freeze({
  isolation: "unsupported",
  seccomp: "unsupported",
  fsConfinement: "unsupported",
  auditSink: "unsupported",
  egressDefaultDeny: "unsupported",
});

/**
 * core context 适配器（T-24 步骤 2）：注入的 base（旧形状 {get, effect}）优先代理，
 * use/set/onDispose 为 core 提供的实现——set 写本地值（get 在 base 未命中时回落），
 * use/onDispose 的逆操作按 LIFO 撤销（dispose 逆序执行）。
 */
export function createCoreContext(
  base?:
    | CoreContextLike
    | { get<T>(key: CoeffectKey<T>): T; effect(callback: (ctx: CoreContextLike) => Effect, label?: string): Disposer }
    | undefined
): CoreContextLike & { dispose: () => void } {
  const values = new Map<symbol, unknown>();
  const reversals: (() => void)[] = [];
  return {
    get(key) {
      if (base !== undefined) {
        try {
          return base.get(key);
        } catch (error) {
          if (values.has(key.symbol)) return values.get(key.symbol) as never;
          throw error;
        }
      }
      if (values.has(key.symbol)) return values.get(key.symbol) as never;
      throw new Error(`CORE_CONTEXT_KEY_MISSING: ${String(key.namespace)}/${String(key.name)}`);
    },
    effect(callback, label) {
      if (base !== undefined) return base.effect(callback, label);
      // 无 base 时没有 framework Effect 运行时：同步执行回调并返回空逆（如实不假装有 fiber 语义）。
      callback(undefined as never);
      return () => {};
    },
    use(component) {
      const reversal = component.apply();
      const wrapped = () => {
        if (typeof reversal === "function") reversal();
      };
      reversals.push(wrapped);
      let armed = true;
      // 全仓 Disposer 惯例：调用即撤销（先移出 LIFO 栈，再执行逆操作；dispose() 只撤销剩余项）。
      return () => {
        if (!armed) return;
        armed = false;
        const index = reversals.indexOf(wrapped);
        if (index >= 0) reversals.splice(index, 1);
        wrapped();
      };
    },
    set(key, value) {
      values.set(key.symbol, value);
    },
    onDispose(fn) {
      const wrapped = () => fn();
      reversals.push(wrapped);
      let armed = true;
      return () => {
        if (!armed) return;
        armed = false;
        const index = reversals.indexOf(wrapped);
        if (index >= 0) reversals.splice(index, 1);
        wrapped();
      };
    },
    dispose() {
      for (const reversal of [...reversals].reverse()) reversal();
      reversals.length = 0;
    },
  };
}

/**
 * 批量/单条入参归一（T-21 步骤 3）：非法参数显式抛错（调用方 reject/上抛），
 * 避免运行时把非法输入静默当成 0 条或 1 条处理。
 */
function normalizeInboxMessages(input: AgentMessage | readonly AgentMessage[], api: string): readonly AgentMessage[] {
  if (Array.isArray(input)) {
    for (const message of input) {
      if (message === null || typeof message !== "object" || typeof (message as AgentMessage).role !== "string") {
        throw new Error(`${api}: expected AgentMessage[] entries`);
      }
    }
    return input;
  }
  if (input === null || typeof input !== "object" || typeof (input as AgentMessage).role !== "string") {
    throw new Error(`${api}: expected AgentMessage or AgentMessage[]`);
  }
  return [input as AgentMessage];
}


/** 核心 loop 钩子契约：由 facade 侧的编排注入。 */
export interface CoreLoopHooks {
  readonly prepareNextTurn?: (context: unknown, signal?: AbortSignal) => unknown | Promise<unknown>;
  readonly prepareRequest?: (request: unknown, signal?: AbortSignal) => unknown | Promise<unknown>;
  readonly finishTurn?: LoopRuntime["finishTurn"];
  readonly pollFollowUp?: LoopRuntime["pollFollowUp"];
}

function createSharedEventBus(): EventBus {
  const listeners = new Map<string, Set<(event: AgentEvent) => void>>();
  return {
    on(name, listener) {
      let bucket = listeners.get(name);
      if (bucket === undefined) {
        bucket = new Set();
        listeners.set(name, bucket);
      }
      bucket.add(listener);
      return () => { bucket?.delete(listener); };
    },
    emit(name, event) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(event);
    },
  };
}

