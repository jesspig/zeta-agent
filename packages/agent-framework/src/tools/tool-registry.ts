import type { Disposer } from "@zeta-agent/framework";

import {
  type ToolCleanupContext,
  type ToolInputSchema,
  type ToolExecutionMode,
  type ToolRetryPolicy,
} from "./types";

export interface ToolUpdate {
  readonly callId: string;
  readonly tool: string;
  readonly phase: "update";
  readonly partialResult: unknown;
  readonly terminate: (reason?: string) => void;
}

export interface ToolExecuteContext {
  readonly onUpdate: (partialResult: unknown) => void;
  readonly terminate: (reason?: string) => void;
  readonly terminated: () => boolean;
  readonly signal?: AbortSignal;
}

export interface ToolDescriptor {
  readonly name: string;
  readonly inputSchema: ToolInputSchema;
  readonly outputSchema?: readonly string[];
  readonly execute: (
    input: Readonly<Record<string, unknown>>,
    exec: ToolExecuteContext
  ) => unknown | Promise<unknown>;
  readonly prepareArguments?: (args: unknown) => unknown | Promise<unknown>;
  readonly executionMode?: ToolExecutionMode;
  readonly timeoutMs?: number;
  readonly retry?: ToolRetryPolicy;
  readonly cleanup?: (context: ToolCleanupContext) => void | Promise<void>;
}

export interface ToolRegistry {
  registerTool(tool: ToolDescriptor): Disposer;
  getTool(name: string): ToolDescriptor | undefined;
  readonly size: number;
}

export function createToolRegistry(): ToolRegistry {
  const tools = new Map<string, ToolDescriptor>();
  return {
    registerTool(tool) {
      if (tools.has(tool.name)) throw new Error("TOOL_DUPLICATE");
      tools.set(tool.name, tool);
      return () => {
        tools.delete(tool.name);
      };
    },
    getTool: (name) => tools.get(name),
    get size() {
      return tools.size;
    },
  };
}
