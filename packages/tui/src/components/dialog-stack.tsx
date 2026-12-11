/**
 * 对话框栈：打开、替换、关闭、清空与焦点恢复。
 *
 * 语义对照规格 D-01 至 D-09：
 * - 第一次打开时记住当前焦点并压入模态作用域，底层输入暂停；
 * - 已有对话框时再次打开：旧对话框的关闭回调各执行一次，然后显示新对话框；
 * - 关闭顶层后执行其关闭回调一次；栈空后约 1 毫秒恢复原焦点；
 * - 同一对话框、同一来源重复打开被忽略。
 */
import { createContext, createSignal, useContext, type JSX, type ParentProps } from "solid-js";
import { createFocusController, type FocusController } from "../keymap-focus";

export type DialogSize = "medium" | "large" | "xlarge";

export interface DialogEntry {
  readonly id: string;
  /** 打开来源；同一 id 且同一来源的重复打开被忽略。 */
  readonly source?: string;
  readonly size?: DialogSize;
  readonly centered?: boolean;
  readonly render: () => JSX.Element;
  /** 关闭回调；替换、关闭与清空时各执行一次。 */
  readonly onClose?: () => void;
}

export interface DialogStack {
  /** 打开对话框；重复打开被忽略时返回 false。 */
  open(entry: DialogEntry): boolean;
  /** 强制替换当前对话框。 */
  replace(entry: DialogEntry): void;
  /** 关闭顶层；无对话框时返回 false。 */
  close(): boolean;
  /** 关闭全部对话框。 */
  closeAll(): void;
  top(): DialogEntry | undefined;
  entries(): readonly DialogEntry[];
  size(): number;
  isOpen(): boolean;
  /** 模态焦点控制器；关闭后恢复底层输入状态。 */
  readonly focus: FocusController;
  dispose(): void;
}

export interface DialogStackOptions {
  readonly focus?: FocusController;
  /** 栈空后恢复焦点的延迟，默认 1 毫秒。 */
  readonly restoreDelayMs?: number;
}

function runClose(entry: DialogEntry): void {
  try {
    entry.onClose?.();
  } catch {
    // 关闭回调抛错不阻断后续对话框显示或关闭。
  }
}

export function createDialogStack(options: DialogStackOptions = {}): DialogStack {
  const focus = options.focus ?? createFocusController();
  const restoreDelayMs = options.restoreDelayMs ?? 1;
  const [entries, setEntries] = createSignal<readonly DialogEntry[]>([]);
  let modal: (() => void) | undefined;
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const cancelRestore = (): void => {
    if (restoreTimer !== undefined) {
      clearTimeout(restoreTimer);
      restoreTimer = undefined;
    }
  };

  const ensureModal = (): void => {
    if (modal !== undefined) return;
    modal = focus.pushModal({ id: "dialog" });
  };

  const scheduleRestore = (): void => {
    cancelRestore();
    restoreTimer = setTimeout(() => {
      restoreTimer = undefined;
      const release = modal;
      modal = undefined;
      release?.();
    }, restoreDelayMs);
  };

  const replaceAll = (next: readonly DialogEntry[]): void => {
    const previous = entries();
    for (const entry of [...previous].reverse()) runClose(entry);
    setEntries(next);
    if (next.length > 0) {
      cancelRestore();
      ensureModal();
    } else {
      scheduleRestore();
    }
  };

  return {
    focus,
    open(entry) {
      if (disposed) return false;
      const current = entries();
      const top = current[current.length - 1];
      if (top !== undefined && top.id === entry.id && top.source === entry.source) return false;
      if (current.length > 0) {
        replaceAll([entry]);
        return true;
      }
      setEntries([entry]);
      ensureModal();
      return true;
    },
    replace(entry) {
      if (disposed) return;
      replaceAll([entry]);
    },
    close() {
      if (disposed) return false;
      const current = entries();
      const top = current[current.length - 1];
      if (top === undefined) return false;
      runClose(top);
      const rest = current.slice(0, -1);
      setEntries(rest);
      if (rest.length === 0) scheduleRestore();
      return true;
    },
    closeAll() {
      if (disposed) return;
      if (entries().length === 0) return;
      replaceAll([]);
    },
    top() {
      return entries()[entries().length - 1];
    },
    entries() {
      return entries();
    },
    size() {
      return entries().length;
    },
    isOpen() {
      return entries().length > 0;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelRestore();
      for (const entry of [...entries()].reverse()) runClose(entry);
      setEntries([]);
      const release = modal;
      modal = undefined;
      release?.();
    },
  };
}

const DialogStackContext = createContext<DialogStack>();

export function DialogStackProvider(props: ParentProps<{ readonly stack: DialogStack }>) {
  return <DialogStackContext.Provider value={props.stack}>{props.children}</DialogStackContext.Provider>;
}

export function useDialogStack(): DialogStack | undefined {
  return useContext(DialogStackContext);
}
