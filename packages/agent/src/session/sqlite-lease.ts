import type { Database } from "bun:sqlite";
import { createFrameId, SessionStoreError, type CasSessionLease, type SessionStoreOptions } from "./store";
import { classify } from "./sqlite-schema";

export interface SqliteLeaseOptions {
  readonly db: Database;
  readonly faults?: SessionStoreOptions["faults"];
  readonly leaseOwner: string;
  readonly leaseTtlMs: number;
  readonly retryMs: number;
  readonly now: () => number;
}

export interface SqliteLeaseHandle {
  acquireLeaseWithFault(): Promise<CasSessionLease>;
  releaseLease(): void;
  current(): CasSessionLease | undefined;
}

/** 租约状态封装在模块内；调用方不传入可变 state 对象。 */
export function createSqliteLease(options: SqliteLeaseOptions): SqliteLeaseHandle {
  const { db, leaseOwner, leaseTtlMs, retryMs, now } = options;
  let currentLease: CasSessionLease | undefined;

  function latestLease(): CasSessionLease | undefined {
    const row = db
      .query("SELECT generation, owner, expires_at, token FROM leases ORDER BY generation DESC LIMIT 1")
      .get() as { generation: number; owner: string; expires_at: number; token: string } | undefined;
    return row === null || row === undefined
      ? undefined
      : { generation: row.generation, owner: row.owner, expiresAt: row.expires_at, token: row.token };
  }

  async function acquireLease(): Promise<CasSessionLease> {
    const deadline = Date.now() + retryMs;
    for (;;) {
      const latest = latestLease();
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
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = db
          .query(
            "INSERT INTO leases (generation, owner, expires_at, token) " +
              "SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM leases WHERE generation = ?)"
          )
          .run(generation, lease.owner, lease.expiresAt, lease.token, generation);
        db.exec("COMMIT");
        if (result.changes === 0) {
          if (Date.now() > deadline) throw new SessionStoreError("SESSION_LEASE_BUSY", "租约被其他写入者持有");
          await new Promise<void>((resolve) => setTimeout(resolve, 2));
          continue;
        }
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // 事务已结束；保留原始错误。
        }
        throw classify(error, "lease");
      }
      if ((latestLease()?.generation ?? -1) > generation) {
        if (Date.now() > deadline) throw new SessionStoreError("SESSION_LEASE_BUSY", "租约被其他写入者持有");
        continue;
      }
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
    db.query("DELETE FROM leases WHERE generation = ? AND token = ?").run(held.generation, held.token);
    currentLease = undefined;
  }

  return { acquireLeaseWithFault, releaseLease, current: () => currentLease };
}
