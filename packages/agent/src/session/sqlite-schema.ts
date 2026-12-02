import { mkdirSync } from "node:fs";
import { Database } from "bun:sqlite";
import { dirname, resolve } from "node:path";
import type { CompactionLineage, SemanticRecap } from "@zeta-agent/agent-framework";
import {
  assertSessionFrame,
  createFrameId,
  createHeader,
  describeUnknownOutcome,
  DURABLE_UNKNOWN_VOCABULARY,
  leaseLockKey,
  projectSessionFrames,
  SESSION_STORE_VERSION,
  SessionStoreError,
  withPathLock,
  type AppendReceipt,
  type CasSessionLease,
  type MigrationResult,
  type PendingIntent,
  type RecapOptions,
  type RecoveryResult,
  type SessionFrame,
  type SessionHeader,
  type SessionLease,
  type SessionProjection,
  type SessionStore,
  type SessionStoreOptions,
  type SessionStoreState,
} from "./store";

export interface SqliteSessionStoreOptions extends SessionStoreOptions {
  readonly rootFrameId?: string;
}

export interface SqliteSessionStore extends SessionStore {
  pragma(name: string): string | number;
  frameCount(): number;
}

interface QueuedAppend {
  frame: SessionFrame;
  readonly advanceLeaf: boolean;
  resolve(receipt: AppendReceipt): void;
  reject(error: unknown): void;
}


export function createDirectory(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}

export function metaValue(db: Database, key: string): string | undefined {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value;
}

export function setMeta(db: Database, key: string, value: string): void {
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value
  );
}

export function readFrames(db: Database): { frames: SessionFrame[]; badLines: number } {
  const exists = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'frames'")
    .get();
  if (exists === null || exists === undefined) return { frames: [], badLines: 0 };
  const rows = db.query("SELECT payload FROM frames ORDER BY seq").all() as Array<{ payload: string }>;
  const frames: SessionFrame[] = [];
  let badLines = 0;
  for (const row of rows) {
    try {
      const frame = JSON.parse(row.payload) as SessionFrame;
      assertSessionFrame(frame);
      frames.push(frame);
    } catch {
      badLines += 1;
    }
  }
  return { frames, badLines };
}

interface PendingRow extends PendingIntent {
  readonly status: string;
}

export function readPending(db: Database): PendingRow[] {
  const rows = db.query("SELECT id, frame_id, payload, status FROM pending ORDER BY rowid").all() as Array<{
    id: string;
    frame_id: string;
    payload: string;
    status: string;
  }>;
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    frame: JSON.parse(row.payload) as SessionFrame,
  }));
}

export function classify(error: unknown, phase: "lease" | "pending" | "before" | "frame"): SessionStoreError {
  if (error instanceof SessionStoreError) return error;
  if (phase === "lease" || phase === "pending" || phase === "before") {
    return new SessionStoreError("SESSION_RETRYABLE", `写入未提交：${String(error)}`);
  }
  return new SessionStoreError("SESSION_UNKNOWN_OUTCOME", `提交结果未知：${String(error)}`);
}

