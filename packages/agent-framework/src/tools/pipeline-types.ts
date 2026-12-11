import type {
  PipelineToolCall,
  PipelineToolResult,
  ToolBudgets,
  ToolCompletionSink,
  ToolExecutionConfig,
} from "./types";
import type { ToolRegistry, ToolUpdate } from "./tool-registry";
import type { ToolLeaseManager } from "./tool-leases";
import type { TerminationController } from "./termination";

export type ToolCall = PipelineToolCall;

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
  readonly audit?: (event: ToolAuditEvent) => void;
  readonly toolLeases?: ToolLeaseManager;
  readonly timeoutConfirmationMs?: number;
  readonly clock?: () => number;
  readonly onUpdate?: (update: ToolUpdate) => void;
  readonly controller?: TerminationController;
  readonly toolExecution?: ToolExecutionConfig;
  readonly manager?: ToolHookRunner;
  readonly beforeToolCall?: BeforeToolCallHook | readonly BeforeToolCallHook[];
  readonly afterToolCall?: AfterToolCallHook | readonly AfterToolCallHook[];
  readonly signal?: AbortSignal;
  readonly completionSink?: ToolCompletionSink;
  readonly publisher?: ToolPublisher;
  readonly timeoutMs?: number;
  readonly budgets?: ToolBudgets;
}
