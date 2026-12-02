import { createLeaseRenewer, type ControlFence, type ControlLease, type LeaseRenewer } from "./control-lease";
import type { EventHub } from "./daemon-types";

export interface DaemonLifecycleOptions {
  readonly fence: ControlFence;
  readonly hub: EventHub;
  readonly owner: string;
  readonly now: () => number;
  readonly heartbeatMs: number;
  readonly leaseTtlMs: number;
  readonly leaseRenewMs: number;
  readonly leaseAutoRecover: boolean;
  readonly autoRestart: boolean;
  readonly force: boolean;
  onLeaseRecovered(generation: number): void;
  onHeartbeat(now: number): void;
  onBeforeRestart(): void | Promise<void>;
  onAfterRestart(generation: number): void | Promise<void>;
}

export interface DaemonLifecycleHandle {
  readonly generation: number;
  readonly lease: ControlLease | undefined;
  readonly leaseActive: boolean;
  readonly renewer: LeaseRenewer | undefined;
  readonly closed: boolean;
  readonly faulted: boolean;
  readonly draining: boolean;
  readonly inFlight: number;
  readonly restartCount: number;
  readonly handoverCount: number;
  readonly leasePhase: string;
  readonly renewals: number;
  readonly failures: number;
  beginRpc(): void;
  endRpc(): void;
  drain(): Promise<void>;
  fault(): void;
  replaceLease(): void;
  markHandover(): void;
  restart(): Promise<void>;
  stop(): void;
}

/** 租约、在途 RPC、重启代次与定时器的状态全部由生命周期模块自持。 */
export function createDaemonLifecycle(options: DaemonLifecycleOptions): DaemonLifecycleHandle {
  const { fence, hub, owner, now, heartbeatMs, leaseTtlMs, leaseRenewMs } = options;
  let activeLease: ControlLease | undefined = options.force ? fence.replace(owner) : fence.tryAcquire(owner);
  let ownedGeneration = activeLease?.generation ?? fence.generation;
  let renewer: LeaseRenewer | undefined = activeLease === undefined ? undefined : installRenewer(activeLease);
  let closed = false;
  let faulted = false;
  let draining = false;
  let restarting: Promise<void> | undefined;
  let restartCount = 0;
  let handoverCount = 0;
  let inFlight = 0;
  const drainWaiters = new Set<() => void>();

  function installRenewer(lease: ControlLease): LeaseRenewer {
    return createLeaseRenewer({
      lease,
      ttlMs: leaseTtlMs,
      now,
      reacquire: options.leaseAutoRecover === false ? undefined : () => fence.tryAcquire(owner) ?? undefined,
      onPhaseChange(phase, reason) {
        if (phase === "expired") {
          hub.emit({ type: "daemon.lease.expired", reason, generation: ownedGeneration });
          return;
        }
        if (phase === "active" && reason === "RECOVERED") {
          const recovered = renewer?.lease;
          if (recovered !== undefined) {
            activeLease = recovered;
            ownedGeneration = recovered.generation;
            options.onLeaseRecovered(ownedGeneration);
            hub.emit({ type: "daemon.lease.recovered", generation: ownedGeneration });
          }
        }
      },
    });
  }

  function leaseActive(): boolean {
    return renewer !== undefined && renewer.active && activeLease !== undefined && activeLease.active;
  }

  function beginRpc(): void {
    inFlight += 1;
  }

  function endRpc(): void {
    inFlight = Math.max(0, inFlight - 1);
    if (inFlight === 0) {
      for (const resolve of [...drainWaiters]) resolve();
      drainWaiters.clear();
    }
  }

  function drain(): Promise<void> {
    if (inFlight === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      drainWaiters.add(resolve);
    });
  }

  async function restart(): Promise<void> {
    if (closed) throw new Error("DAEMON_CLOSED");
    if (restarting !== undefined) return restarting;
    restarting = (async () => {
      draining = true;
      try {
        await drain();
        if (closed) return;
        await options.onBeforeRestart();
        const next = fence.replace(owner);
        activeLease = next;
        if (renewer === undefined) renewer = installRenewer(next);
        else renewer.reset(next);
        ownedGeneration = next.generation;
        faulted = false;
        restartCount += 1;
        await options.onAfterRestart(next.generation);
        hub.emit({ type: "daemon.restart", generation: next.generation });
      } finally {
        draining = false;
        restarting = undefined;
      }
    })();
    return restarting;
  }

  const timer = setInterval(() => {
    if (closed) return;
    const stamped = Date.now();
    options.onHeartbeat(stamped);
    if (faulted && options.autoRestart === true) void restart();
  }, heartbeatMs);
  timer.unref?.();

  const leaseTimer =
    leaseRenewMs > 0
      ? setInterval(() => {
          if (closed || renewer === undefined || renewer.phase === "released") return;
          renewer.tick(now());
        }, leaseRenewMs)
      : undefined;
  leaseTimer?.unref?.();

  return {
    get generation() {
      return ownedGeneration;
    },
    get lease() {
      return leaseActive() ? activeLease : undefined;
    },
    get leaseActive() {
      return leaseActive();
    },
    get renewer() {
      return renewer;
    },
    get closed() {
      return closed;
    },
    get faulted() {
      return faulted;
    },
    get draining() {
      return draining;
    },
    get inFlight() {
      return inFlight;
    },
    get restartCount() {
      return restartCount;
    },
    get handoverCount() {
      return handoverCount;
    },
    get leasePhase() {
      return renewer?.phase ?? "none";
    },
    get renewals() {
      return renewer?.renewals ?? 0;
    },
    get failures() {
      return renewer?.failures ?? 0;
    },
    beginRpc,
    endRpc,
    drain,
    fault() {
      faulted = true;
    },
    replaceLease() {
      const next = fence.replace(owner);
      activeLease = next;
      if (renewer === undefined) renewer = installRenewer(next);
      else renewer.reset(next);
      ownedGeneration = next.generation;
    },
    markHandover() {
      handoverCount += 1;
    },
    restart,
    stop() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (leaseTimer !== undefined) clearInterval(leaseTimer);
      renewer?.release();
      activeLease = undefined;
      for (const resolve of [...drainWaiters]) resolve();
      drainWaiters.clear();
    },
  };
}
