import type { Disposer } from "@zeta-agent/framework";
import type { PermissionBehavior } from "@zeta-agent/agent-framework";

export interface StageToolDeclaration {
  readonly tool: string;
  readonly stages: readonly string[];
}

export interface BeforeToolCallContext {
  readonly stage: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** 钩子只产出证据，不是裁决；唯一裁决由 authorizeToolCall 产出。 */
export interface GateDecision {
  readonly behavior: PermissionBehavior;
  readonly reason?: string;
}

export type BeforeToolCallHook = (
  context: BeforeToolCallContext,
  next: (decision: GateDecision) => void
) => void | Promise<void>;

/** 纯数据门禁：只保存声明与钩子；evaluation 由唯一裁决入口消费。 */
export interface PermissionGate {
  readonly declarations: readonly StageToolDeclaration[];
  readonly hooks: readonly BeforeToolCallHook[];
  declareTools(declarations: readonly StageToolDeclaration[]): Disposer;
  addBeforeToolCall(hook: BeforeToolCallHook): Disposer;
  toolsForStage(stage: string): readonly string[];
  readonly hookCount: number;
}

export function createPermissionGate(): PermissionGate {
  const declarations: StageToolDeclaration[] = [];
  const hooks: BeforeToolCallHook[] = [];
  return {
    get declarations() {
      return Object.freeze([...declarations]);
    },
    get hooks() {
      return Object.freeze([...hooks]);
    },
    declareTools(items) {
      declarations.push(...items);
      return () => {
        for (const item of items) {
          const index = declarations.indexOf(item);
          if (index >= 0) declarations.splice(index, 1);
        }
      };
    },
    addBeforeToolCall(hook) {
      hooks.push(hook);
      return () => {
        const index = hooks.indexOf(hook);
        if (index >= 0) hooks.splice(index, 1);
      };
    },
    toolsForStage(stage) {
      const names = new Set<string>();
      for (const item of declarations) {
        if (item.stages.includes(stage)) names.add(item.tool);
      }
      return [...names].sort();
    },
    get hookCount() {
      return hooks.length;
    },
  };
}
