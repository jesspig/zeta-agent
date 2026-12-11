/**
 * 模式栈：维护基础模式与压入的上下文模式。
 *
 * 语义要点：
 * - 初始模式为 base；
 * - 同一模式可压入多次，每次独立；
 * - 当前模式是栈中最新的活动模式；非活动模式保留位置但不阻塞其他模式；
 * - 弹出幂等：再次调用无错误、无状态变化。
 */
export type Disposable = () => void;

export interface ModeEntry {
  readonly mode: string;
  readonly active: () => boolean;
}

export interface ModeStack {
  /** 栈中最新的活动模式；没有活动模式时为 base。 */
  current(): string;
  /** 当前栈的全部条目，从底到顶。 */
  entries(): readonly ModeEntry[];
  /** 压入模式，返回幂等弹出函数。 */
  push(mode: string, active?: () => boolean): Disposable;
  /** 是否存在指定模式的条目（无论是否活动）。 */
  has(mode: string): boolean;
}

export function createModeStack(initial = "base"): ModeStack {
  const stack: ModeEntry[] = [];
  return {
    current() {
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        const entry = stack[index];
        if (entry !== undefined && entry.active()) return entry.mode;
      }
      return initial;
    },
    entries() {
      return [...stack];
    },
    push(mode, active = () => true) {
      const entry: ModeEntry = { mode, active };
      stack.push(entry);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        const index = stack.indexOf(entry);
        if (index >= 0) stack.splice(index, 1);
      };
    },
    has(mode) {
      return stack.some((entry) => entry.mode === mode);
    },
  };
}
