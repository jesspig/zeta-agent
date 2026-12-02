import { closeSync, existsSync, fsyncSync, openSync, readFileSync, readdirSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { atomicWriteFileSync } from "@zeta-agent/security";
import {
  createFrameId,
  SessionStoreError,
  type CasSessionLease,
  type SessionStoreOptions,
} from "./store";

export interface JsonlLeaseOptions {
  readonly path: string;
  readonly leaseOwner: string;
  readonly leaseTtlMs: number;
  readonly retryMs: number;
  readonly now: () => number;
  readonly faults?: SessionStoreOptions["faults"];
}

export interface JsonlLeaseHandle {
  acquireLeaseWithFault(): Promise<CasSessionLease>;
  releaseLease(): void;
  current(): CasSessionLease | undefined;
}

/** 租约状态只存在于本模块；调用方只拿到句柄，不持有可变状态对象。 */
export function createJsonlLease(options: JsonlLeaseOptions): JsonlLeaseHandle {
  const { path, leaseOwner, leaseTtlMs, retryMs, now } = options;
  const leasePath = `${path}.lease`;
  const claimPrefix = `${basename(leasePath)}.`;
  let currentLease: CasSessionLease | undefined;

  function leaseClaimPath(generation: number): string {
    return `${leasePath}.${generation}`;
  }

  function readLeaseFile(file: string): CasSessionLease | undefined {
    try {
      const value = JSON.parse(readFileSync(file, "utf8")) as CasSessionLease;
      return typeof value?.owner === "string" && typeof value.expiresAt === "number" ? value : undefined;
    } catch {
      return undefined;
    }
  }

  function currentClaim(): CasSessionLease | undefined {
    let latest: CasSessionLease | undefined;
    if (!existsSync(dirname(leasePath))) return undefined;
    for (const name of readdirSync(dirname(leasePath))) {
      if (!name.startsWith(claimPrefix)) continue;
      const generation = Number(name.slice(claimPrefix.length));
      if (!Number.isInteger(generation)) continue;
      const claim = readLeaseFile(join(dirname(leasePath), name));
      if (claim === undefined || claim.generation !== generation) continue;
      if (latest === undefined || generation > latest.generation) latest = claim;
    }
    return latest;
  }

  async function acquireLease(): Promise<CasSessionLease> {
    const deadline = Date.now() + retryMs;
    for (;;) {
      const latest = currentClaim() ?? readLeaseFile(leasePath);
      if (latest !== undefined && now() <= latest.expiresAt) {
        if (Date.now() > deadline) throw new SessionStoreError("SESSION_LEASE_BUSY", "租约被其他写入者持有");
        await new Promise<void>((resolve) => setTimeout(resolve, 2));
        continue;
      }
      const generation = (latest?.generation ?? 0) + 1;
      const lease: CasSessionLease = {
        owner: leaseOwner,
        expiresAt: now() + leaseTtlMs,
        generation,
        token: createFrameId(),
      };
      try {
        const fd = openSync(leaseClaimPath(generation), "wx");
        try {
          writeSync(fd, JSON.stringify(lease));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          if (Date.now() > deadline) throw new SessionStoreError("SESSION_LEASE_BUSY", "租约被其他写入者持有");
          await new Promise<void>((resolve) => setTimeout(resolve, 2));
          continue;
        }
        throw new SessionStoreError("SESSION_RETRYABLE", `租约获取失败：${String(error)}`);
      }
      if ((currentClaim()?.generation ?? -1) > generation) {
        if (Date.now() > deadline) throw new SessionStoreError("SESSION_LEASE_BUSY", "租约被其他写入者持有");
        continue;
      }
      atomicWriteFileSync(leasePath, JSON.stringify(lease));
      currentLease = lease;
      return lease;
    }
  }

  async function acquireLeaseWithFault(): Promise<CasSessionLease> {
    const lease = await acquireLease();
    try {
      await options.faults?.afterLeaseAcquire?.(lease);
    } catch (error) {
      releaseLease();
      throw new SessionStoreError("SESSION_RETRYABLE", `租约切点失败：${String(error)}`);
    }
    return lease;
  }

  function releaseLease(): void {
    const held = currentLease;
    if (held === undefined) return;
    const claim = readLeaseFile(leaseClaimPath(held.generation));
    if (claim?.token === held.token && claim.owner === held.owner) {
      rmSync(leaseClaimPath(held.generation), { force: true });
    }
    if (readLeaseFile(leasePath)?.token === held.token) rmSync(leasePath, { force: true });
    currentLease = undefined;
  }

  return { acquireLeaseWithFault, releaseLease, current: () => currentLease };
}
