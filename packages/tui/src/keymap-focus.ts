/**
 * 焦点作用域与输入托管。
 *
 * - FocusScope 栈决定哪一组层可达：只有栈顶、且整条前缀都启用的作用域可达；
 * - 托管输入层在多行编辑器聚焦时接管，单行输入框、失焦、暂停或卸载时释放；
 * - 对话框以模态方式压栈：打开时暂停底层输入，关闭后恢复原焦点。
 */
import type { Disposable } from "./keymap-modes";

export interface FocusScope {
  readonly id: string;
  readonly priority?: number;
  readonly enabled?: () => boolean;
}

export interface FocusScopeStack {
  pushScope(scope: FocusScope): Disposable;
  top(): FocusScope | undefined;
  reachable(): FocusScope | undefined;
  isReachable(id: string): boolean;
  scopes(): readonly FocusScope[];
}

export function createFocusScopeStack(): FocusScopeStack {
  const stack: FocusScope[] = [];
  const enabled = (scope: FocusScope): boolean => scope.enabled?.() ?? true;
  const reachable = (): FocusScope | undefined => {
    let last: FocusScope | undefined;
    for (const scope of stack) {
      if (!enabled(scope)) break;
      last = scope;
    }
    return last;
  };
  return {
    pushScope(scope) {
      stack.push(scope);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        const index = stack.indexOf(scope);
        if (index >= 0) stack.splice(index, 1);
      };
    },
    top() {
      return stack[stack.length - 1];
    },
    reachable,
    isReachable(id) {
      return reachable()?.id === id;
    },
    scopes() {
      return [...stack];
    },
  };
}

export type FocusKind = "none" | "single-line" | "multiline";

export interface ManagedInput {
  /** 更新焦点控件类别；离开多行编辑器时释放托管。 */
  setFocus(kind: FocusKind): void;
  focusKind(): FocusKind;
  /** 多行编辑器聚焦且未暂停时由键位层接管编辑手势。 */
  isManaged(): boolean;
  /** 对话框等模态出现时暂停底层输入。 */
  isPaused(): boolean;
  /** 显式接管，返回幂等释放函数。 */
  takeOver(): Disposable;
  /** 立刻释放显式接管。 */
  release(): void;
  /** 暂停输入，返回幂等恢复函数。 */
  pause(): Disposable;
  /** 状态变化订阅，返回退订函数。 */
  onChange(listener: () => void): Disposable;
}

export function createManagedInput(): ManagedInput {
  let kind: FocusKind = "none";
  let paused = 0;
  let holds = 0;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return {
    setFocus(next) {
      if (kind === next) return;
      kind = next;
      if (next !== "multiline") holds = 0;
      notify();
    },
    focusKind: () => kind,
    isManaged: () => paused === 0 && (holds > 0 || kind === "multiline"),
    isPaused: () => paused > 0,
    takeOver() {
      holds += 1;
      notify();
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        holds = Math.max(0, holds - 1);
        notify();
      };
    },
    release() {
      if (holds === 0) return;
      holds = 0;
      notify();
    },
    pause() {
      paused += 1;
      notify();
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        paused = Math.max(0, paused - 1);
        notify();
      };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export interface FocusController extends ManagedInput {
  readonly scopes: FocusScopeStack;
  pushScope(scope: FocusScope): Disposable;
  /**
   * 压入模态作用域并暂停输入；弹出时恢复原焦点与输入状态。
   * 嵌套模态各自独立，弹出顺序与压入相反。
   */
  pushModal(scope?: FocusScope): Disposable;
}

export function createFocusController(): FocusController {
  const scopes = createFocusScopeStack();
  const input = createManagedInput();
  const modalCounter = { value: 0 };
  return {
    scopes,
    pushScope: (scope) => scopes.pushScope(scope),
    ...input,
    pushModal(scope) {
      modalCounter.value += 1;
      const modalScope: FocusScope =
        scope ?? { id: `modal:${modalCounter.value}`, priority: Number.MAX_SAFE_INTEGER };
      const popScope = scopes.pushScope(modalScope);
      const resume = input.pause();
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        resume();
        popScope();
      };
    },
  };
}
