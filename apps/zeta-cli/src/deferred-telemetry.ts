interface DeferredTelemetry {
  readonly started: boolean;
  readonly done: Promise<void>;
  start(): Promise<void>;
}

export function createDeferredTelemetry(load: () => Promise<void>): DeferredTelemetry {
  let started = false;
  let done: Promise<void> = Promise.resolve();
  return {
    get started() {
      return started;
    },
    get done() {
      return done;
    },
    start() {
      if (started) return done;
      started = true;
      done = Promise.resolve().then(load);
      return done;
    },
  };
}

export async function withFirstFrame<T>(deps: {
  render(): Promise<T>;
  afterFirstFrame(): Promise<void>;
}): Promise<T> {
  const frame = await deps.render();
  const activation = deps.afterFirstFrame();
  void Promise.resolve(activation).catch(() => {});
  return frame;
}
