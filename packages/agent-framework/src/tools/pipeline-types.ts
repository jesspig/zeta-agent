import type {
  PipelineToolCall,
  PipelineToolResult,
  ToolBudgets,
  ToolCompletionSink,
  ToolDeclarationDelta,
  ToolExecutionConfig,
  ToolExecutionMode,
} from "./types";
import type { PermissionBehavior as _PB, PermissionGuard, PermissionVerdict } from "./permission-guard";
import type { ToolDescriptor, ToolRegistry, ToolUpdate } from "./tool-registry";
import type { ToolLease, ToolLeaseManager, ToolLeaseOutcome } from "./tool-leases";
import type { TerminationController } from "./termination";

export type ToolCall = PipelineToolCall;

/** 旧流水线结果形状别名：工具字段与计时必填。 */
export type ToolResult = PipelineToolResult;

export interface BeforeToolCallInput {
  readonly call: ToolCall;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface BeforeToolCallResult {
  readonly block?: boolean;
  readonly reason?: string;
  readonly terminate?: boolean;
  readonly args?: Readonly<Record<string, unknown>>;
}

export type BeforeToolCallHook = (
  input: BeforeToolCallInput,
  signal?: AbortSignal
) => BeforeToolCallResult | void | Promise<BeforeToolCallResult | void>;

export interface AfterToolCallInput {
  readonly call: ToolCall;
  readonly output: unknown;
  readonly isError: boolean;
  readonly durationMs: number;
  readonly reason?: string;
}

export interface AfterToolCallResult {
  readonly content?: unknown;
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly usage?: unknown;
  readonly terminate?: boolean;
}

export type AfterToolCallHook = (
  input: AfterToolCallInput,
  signal?: AbortSignal
) => AfterToolCallResult | void | Promise<AfterToolCallResult | void>;

/** T-02 插件管理器满足该结构，工具流水线不直接依赖具体实现。 */
export interface ToolHookRunner {
  run<I>(
    chain: string,
    input: I,
    signal?: AbortSignal,
    options?: { readonly failClosed?: boolean }
  ): Promise<I>;
}

export interface ToolPublisher {
  (result: ToolResult): ToolResult | Promise<ToolResult>;
}

export interface ToolAuditEvent {
  readonly call: ToolCall;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly reason: string;
  readonly phase: "prepare" | "execute";
}

export interface BatchContext {
  readonly registry: ToolRegistry;
  /** 统一拒绝/超时审计出口；调用方负责落盘，不在 pipeline 内直连审计实现。 */
  readonly audit?: (event: ToolAuditEvent) => void;
  /** 每次独立调用的 lease 所有者；idle 与 dispose 据此等待。 */
  readonly toolLeases?: ToolLeaseManager;
  /** 超时后等待工具确认终止的宽限期；超时未确认即返回 unknown。 */
  readonly timeoutConfirmationMs?: number;
  readonly guard?: PermissionGuard;
  readonly verdicts?: readonly PermissionVerdict[];
  readonly bypass?: boolean;
  readonly clock?: () => number;
  readonly onUpdate?: (update: ToolUpdate) => void;
  readonly controller?: TerminationController;
  /** 全局执行策略；缺省沿用现状（并行）。 */
  readonly toolExecution?: ToolExecutionConfig;
  readonly manager?: ToolHookRunner;
  readonly beforeToolCall?: BeforeToolCallHook | readonly BeforeToolCallHook[];
  readonly afterToolCall?: AfterToolCallHook | readonly AfterToolCallHook[];
  readonly signal?: AbortSignal;
  /** finalize（含 cleanup）完成后按完成顺序调用；loop 据此实时发 end 事件。 */
  readonly completionSink?: ToolCompletionSink;
  /** 发布前的最后变换点（facade 在此提交 durable effects 并回填真实结果）。 */
  readonly publisher?: ToolPublisher;
  /** 每次调用的缺省超时；工具自身的 timeoutMs 优先。 */
  readonly timeoutMs?: number;
  readonly budgets?: ToolBudgets;
}
