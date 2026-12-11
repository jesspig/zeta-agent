import type { Disposer, FiberContext } from "@zeta-agent/cordis/types";
import type { DispatchOptions, EventBus, EventName, Listener, WaterfallListener } from "./types";

export type { DispatchOptions, EventBus, EventName, Listener, WaterfallListener } from "./types";

export interface EventBusOptions {
  readonly onError?: (error: unknown) => void;
  readonly ctx?: Pick<FiberContext, "effect">;
}

export function createEventBus(options: EventBusOptions = {}): EventBus {
  const listeners = new Map<string, Array<{ listener: Listener<EventName>; scope?: symbol }>>();

  function on<N extends EventName>(
    name: N,
    listener: Listener<N>,
    opts?: DispatchOptions
  ): Disposer {
    const entry = { listener: listener as Listener<EventName>, scope: opts?.scope };
    const bucket = listeners.get(name) ?? [];
    bucket.push(entry);
    listeners.set(name, bucket);
    const detach: Disposer = () => {
      const current = listeners.get(name) ?? [];
      listeners.set(
        name,
        current.filter((item) => item !== entry)
      );
    };
    return options.ctx ? options.ctx.effect(() => detach) : detach;
  }

  function matching(name: EventName, opts?: DispatchOptions): Listener<EventName>[] {
    return (listeners.get(name) ?? [])
      .filter((entry) => opts?.scope === undefined || entry.scope === opts.scope)
      .map((entry) => entry.listener);
  }

  return {
    on,
    emit(name, payload, opts) {
      for (const listener of matching(name, opts)) {
        try {
          const result = listener(payload);
          if (result !== undefined && typeof (result as PromiseLike<unknown>).then === "function") {
            Promise.resolve(result).catch((error) => options.onError?.(error));
          }
        } catch (error) {
          options.onError?.(error);
        }
      }
    },
    async parallel(name, payload, opts) {
      const results = await Promise.allSettled(
        matching(name, opts).map((listener) => Promise.resolve().then(() => listener(payload)))
      );
      const errors = results
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => result.reason);
      if (errors.length > 0) throw new AggregateError(errors, `event ${name} parallel 失败`);
    },
    async serial(name, payload, opts) {
      for (const listener of matching(name, opts)) {
        const result = await listener(payload);
        if (result !== false && result !== null && result !== undefined) return result;
      }
      return undefined;
    },
    async bail(name, payload, opts) {
      let bailed = false;
      for (const listener of matching(name, opts)) {
        const result = await listener(payload);
        if (result !== false && result !== null && result !== undefined) {
          bailed = true;
          break;
        }
      }
      return bailed;
    },
    async waterfall(name, payload, opts) {
      let current: unknown = payload;
      for (const listener of matching(name, opts)) {
        let advanced = false;
        await (listener as WaterfallListener<EventName>)(current as never, (value) => {
          if (advanced) throw new Error("waterfall next() 重复调用");
          advanced = true;
          current = value;
        });
      }
      return current as never;
    },
  };
}
