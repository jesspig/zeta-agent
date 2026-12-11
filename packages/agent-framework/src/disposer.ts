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
