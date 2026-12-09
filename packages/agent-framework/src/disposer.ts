/**
 * 全仓 Disposer 惯例：调用即撤销，重复调用无副作用。
 * 撤销前先把自己从所属栈里摘掉，保证 dispose() 只撤销剩余项（不会二次执行逆操作）。
 */
export function createTrackedDisposer<T>(stack: T[], entry: T, run: () => void): () => void {
  let armed = true;
  return () => {
    if (!armed) return;
    armed = false;
    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    run();
  };
}
