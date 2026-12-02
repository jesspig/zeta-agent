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

export interface TerminationController {
  readonly signal: AbortSignal;
  readonly terminated: boolean;
  readonly reason?: string;
  terminate(reason?: string): void;
}

export function createTerminationController(): TerminationController {
  const abort = new AbortController();
  let terminated = false;
  let reason: string | undefined;
  return {
    get signal() {
      return abort.signal;
    },
    get terminated() {
      return terminated;
    },
    get reason() {
      return reason;
    },
    terminate(input?: string) {
      if (terminated) return;
      terminated = true;
      reason = input ?? "terminated";
      abort.abort(reason);
    },
  };
}

/** 旧流水线调用形状别名：tool/input 必填。 */
