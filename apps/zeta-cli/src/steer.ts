export function createSteerLock(): { tryAcquire(): boolean; release(): void } {
  let active = false;
  return {
    tryAcquire() {
      if (active) return false;
      active = true;
      return true;
    },
    release() {
      active = false;
    },
  };
}

export function createSteerRunner(deps: {
  isBusy(): boolean;
  prompt(text: string): Promise<unknown>;
  waitForIdle(): Promise<void>;
  onBusy(): void;
  onError(error: unknown): void;
  restoreDraft?(text: string): void;
}): { start(text: string): { accepted: boolean; done: Promise<void> } } {
  const lock = createSteerLock();
  return {
    start(text) {
      if (deps.isBusy() || !lock.tryAcquire()) {
        deps.onBusy();
        return { accepted: false, done: Promise.resolve() };
      }
      const done = deps.prompt(text)
        .then(() => deps.waitForIdle())
        .catch((error: unknown) => {
          deps.restoreDraft?.(text);
          deps.onError(error);
        })
        .finally(() => {
          lock.release();
        });
      return { accepted: true, done };
    },
  };
}
