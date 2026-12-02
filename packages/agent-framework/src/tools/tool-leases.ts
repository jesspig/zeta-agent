import type { Disposer } from "@zeta-agent/framework";
import type { AgentMessage } from "../runtime/agent";
import {
  createToolResultMessage,
  normalizeToolArgs,
  shouldTerminateToolBatch,
  toolInput,
  toolName,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type PipelineToolCall,
  type PipelineToolResult,
  type ToolBudgets,
  type ToolCall as UnifiedToolCall,
  type ToolCleanupContext,
  type ToolCompletionSink,
  type ToolInputSchema,
  type ToolResult as UnifiedToolResult,
  type ToolDeclarationDelta,
  type ToolExecutionConfig,
  type ToolExecutionMode,
  type ToolRetryPolicy,
} from "./types";

export type ToolLeaseOutcome = "completed" | "cancelled" | "unknown";

export interface ToolLease {
  readonly id: string;
  readonly signal: AbortSignal;
  readonly outcome: ToolLeaseOutcome | undefined;
  readonly settledPromise: Promise<ToolLeaseOutcome>;
  cancel(reason?: string): void;
  settle(outcome: ToolLeaseOutcome): void;
}

export interface ToolLeaseManager {
  /** 每次独立工具调用建立一个 lease；父信号取消时同步取消本 lease。 */
  acquire(id: string, parents?: readonly (AbortSignal | undefined)[]): ToolLease;
  readonly activeIds: readonly string[];
  readonly activeCount: number;
  waitForIdle(): Promise<void>;
  cancelAll(reason?: string): void;
  /** dispose：先取消，再在宽限期内等待确认；未确认者强制记为 unknown 并返回其 id。 */
  close(options?: { readonly graceMs?: number }): Promise<readonly string[]>;
}

export function createToolLeaseManager(): ToolLeaseManager {
  const leases = new Set<MutableToolLease>();
  let disposed = false;

  return {
    acquire(id, parents = []) {
      if (disposed) throw new Error("TOOL_LEASE_MANAGER_DISPOSED");
      const lease = new MutableToolLease(id, parents, () => leases.delete(lease));
      leases.add(lease);
      return lease;
    },
    get activeIds() {
      return [...leases].map((lease) => lease.id);
    },
    get activeCount() {
      return leases.size;
    },
    async waitForIdle() {
      while (leases.size > 0) await Promise.all([...leases].map((lease) => lease.settledPromise));
    },
    cancelAll(reason = "TOOL_LEASE_CANCELLED") {
      for (const lease of leases) lease.cancel(reason);
    },
    async close(options = {}) {
      if (disposed) return [];
      disposed = true;
      this.cancelAll("TOOL_LEASE_DISPOSED");
      const graceMs = Math.max(0, options.graceMs ?? 50);
      const pending = [...leases];
      if (pending.length === 0) return [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), graceMs);
      });
      const settled = Promise.all(pending.map((lease) => lease.settledPromise)).then(() => true as const);
      const confirmed = await Promise.race([settled, grace]);
      if (timer !== undefined) clearTimeout(timer);
      if (confirmed) return [];
      const unknown = pending.filter((lease) => lease.outcome === undefined);
      for (const lease of unknown) lease.settle("unknown");
      return unknown.map((lease) => lease.id);
    },
  };
}

class MutableToolLease implements ToolLease {
  readonly signal: AbortSignal;
  readonly settledPromise: Promise<ToolLeaseOutcome>;
  private readonly controller = new AbortController();
  private readonly listeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
  private settleFn!: (outcome: ToolLeaseOutcome) => void;
  private result: ToolLeaseOutcome | undefined;

  constructor(
    readonly id: string,
    parents: readonly (AbortSignal | undefined)[],
    private readonly onSettle: () => void
  ) {
    this.settledPromise = new Promise<ToolLeaseOutcome>((resolve) => {
      this.settleFn = resolve;
    });
    this.signal = this.controller.signal;
    for (const parent of parents) {
      if (parent === undefined) continue;
      if (parent.aborted) {
        this.controller.abort(parent.reason ?? "ABORTED");
        continue;
      }
      const listener = (): void => this.cancel(parent.reason ?? "ABORTED");
      parent.addEventListener("abort", listener, { once: true });
      this.listeners.push({ signal: parent, listener });
    }
  }

  get outcome(): ToolLeaseOutcome | undefined {
    return this.result;
  }

  cancel(reason = "TOOL_LEASE_CANCELLED"): void {
    if (this.result !== undefined) return;
    this.controller.abort(reason);
  }

  settle(outcome: ToolLeaseOutcome): void {
    if (this.result !== undefined) return;
    this.result = outcome;
    for (const entry of this.listeners) entry.signal.removeEventListener("abort", entry.listener);
    this.listeners.length = 0;
    this.onSettle();
    this.settleFn(outcome);
  }
}
