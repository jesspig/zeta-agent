import type { Database } from "bun:sqlite";
import {
  assertSessionFrame,
  SessionStoreError,
  withPathLock,
  leaseLockKey,
  type AppendReceipt,
  type RecoveryResult,
  type SessionFrame,
} from "./store";
import { classify } from "./sqlite-schema";
import { frameCount, hasFrame, nextSeq, readFrames, readPending, readState, rootId } from "./sqlite-read";

interface QueuedAppend {
  frame: SessionFrame;
  readonly advanceLeaf: boolean;
  resolve(receipt: AppendReceipt): void;
  reject(error: unknown): void;
}

export interface SqliteLeasePort {
  acquireLeaseWithFault(): Promise<unknown>;
  releaseLease(): void;
}

export interface SqliteAppendOptions {
  readonly db: Database;
  readonly path: string;
  readonly writerId?: string;
  readonly faults?: import("./store").SessionStoreFaults;
  readonly idFactory: () => string;
  readonly createdAt: () => string;
  readonly rootFrameId?: string;
  readonly lease: SqliteLeasePort;
  readonly assertWritable: () => void;
}

export interface SqliteAppendHandle {
  enqueue(frame: SessionFrame, advanceLeaf?: boolean): Promise<AppendReceipt>;
  buildFrame(kind: SessionFrame["kind"], parentId: string | null, extras: Record<string, unknown>): SessionFrame;
  rootId(): string | null;
  recover(): Promise<RecoveryResult>;
  setLeaf(id: string): void;
  frameCount(): number;
}

/** batch / leafId 等写入状态只存在于本模块，store 入口不持有。 */
export function createSqliteAppend(options: SqliteAppendOptions): SqliteAppendHandle {
  const { db, path, writerId, faults, idFactory, createdAt, lease, assertWritable } = options;
  let batch: QueuedAppend[] | undefined;
  let leafId: string | null = options.rootFrameId ?? null;

  function inTransaction(operation: () => void, phase: "pending" | "frame"): void {
    db.exec("BEGIN IMMEDIATE");
    try {
      operation();
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // 事务已结束；保留原始错误。
      }
      throw classify(error, phase);
    }
  }

  function insertPending(entries: readonly QueuedAppend[]): void {
    inTransaction(() => {
      for (const entry of entries) {
        db.query("INSERT INTO pending (id, frame_id, payload) VALUES (?, ?, ?)").run(
          entry.frame.id,
          entry.frame.id,
          JSON.stringify(entry.frame)
        );
      }
    }, "pending");
  }

  function insertFrames(entries: readonly QueuedAppend[]): void {
    inTransaction(() => {
      for (const entry of entries) {
        db.query(
          "INSERT INTO frames (id, seq, parent_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(
          entry.frame.id,
          entry.frame.seq,
          entry.frame.parentId,
          entry.frame.kind,
          JSON.stringify(entry.frame),
          entry.frame.createdAt
        );
      }
    }, "frame");
  }

  function cancelPending(rows: readonly { id: string }[]): void {
    inTransaction(() => {
      for (const row of rows) db.query("UPDATE pending SET status = 'cancelled' WHERE id = ?").run(row.id);
    }, "pending");
  }

  function deletePending(rows: readonly { id: string }[]): void {
    inTransaction(() => {
      for (const row of rows) db.query("DELETE FROM pending WHERE id = ?").run(row.id);
    }, "frame");
  }

  async function flush(): Promise<void> {
    const entries = batch ?? [];
    batch = undefined;
    if (entries.length === 0) return;
    let failure: unknown;
    await withPathLock(leaseLockKey(path, writerId), async () => {
      try {
        assertWritable();
        await lease.acquireLeaseWithFault();
        let seq = nextSeq(db);
        let parent = rootId(db, leafId);
        for (const entry of entries) {
          entry.frame = {
            ...entry.frame,
            seq,
            parentId: entry.advanceLeaf ? parent : entry.frame.parentId,
          };
          if (entry.advanceLeaf) parent = entry.frame.id;
          seq += 1;
        }
        insertPending(entries);
        try {
          await faults?.beforeCommit?.(entries.map((entry) => entry.frame));
        } catch (error) {
          throw classify(error, "before");
        }
        try {
          await faults?.duringCommit?.(entries.map((entry) => entry.frame));
        } catch (error) {
          throw classify(error, "frame");
        }
        insertFrames(entries);
        try {
          await faults?.afterCommit?.(entries.map((entry) => entry.frame));
        } catch (error) {
          throw classify(error, "frame");
        }
        deletePending(entries.map((entry) => ({ id: entry.frame.id })));
      } catch (error) {
        failure = error;
        if (error instanceof SessionStoreError && error.code === "SESSION_UNKNOWN_OUTCOME") {
          for (const entry of entries) {
            if (hasFrame(db, entry.frame.id)) leafId = entry.frame.id;
          }
        }
        if (error instanceof SessionStoreError && error.code === "SESSION_RETRYABLE") {
          try {
            cancelPending(entries.map((entry) => ({ id: entry.frame.id })));
          } catch {
            // pending 可能已由崩溃恢复清理；主错误保持不变。
          }
        }
      } finally {
        lease.releaseLease();
      }
    });
    for (const entry of entries) {
      if (failure !== undefined) {
        entry.reject(failure);
      } else {
        if (entry.advanceLeaf) leafId = entry.frame.id;
        entry.resolve({ frameId: entry.frame.id, seq: entry.frame.seq, outcome: "committed" });
      }
    }
  }

  function enqueue(frame: SessionFrame, advanceLeaf = true): Promise<AppendReceipt> {
    return new Promise<AppendReceipt>((resolve, reject) => {
      batch ??= [];
      batch.push({ frame, advanceLeaf, resolve, reject });
      if (batch.length === 1) queueMicrotask(() => void flush());
    });
  }

  function buildFrame(kind: SessionFrame["kind"], parentId: string | null, extras: Record<string, unknown>): SessionFrame {
    const frame = { id: idFactory(), seq: nextSeq(db), parentId, createdAt: createdAt(), kind, ...extras };
    assertSessionFrame(frame);
    return frame;
  }

  async function recover(): Promise<RecoveryResult> {
    return withPathLock(leaseLockKey(path, writerId), async () => {
      await lease.acquireLeaseWithFault();
      try {
        const pending = readPending(db);
        const ids = new Set(readFrames(db).frames.map((frame) => frame.id));
        const committed: string[] = [];
        const retryable: string[] = [];
        for (const intent of pending) {
          if (intent.status === "cancelled") {
            retryable.push(intent.frame.id);
            continue;
          }
          if (ids.has(intent.frame.id)) committed.push(intent.frame.id);
          else retryable.push(intent.frame.id);
        }
        deletePending(pending.map((intent) => ({ id: intent.id })));
        return { state: readState(db), committed, retryable, badLines: readFrames(db).badLines };
      } finally {
        lease.releaseLease();
      }
    });
  }

  return {
    enqueue,
    buildFrame,
    rootId: () => rootId(db, leafId),
    recover,
    setLeaf(id: string) {
      leafId = id;
    },
    frameCount: () => frameCount(db),
  };
}
