import type { Database } from "bun:sqlite";
import {
  assertSessionFrame,
  createHeader,
  describeUnknownOutcome,
  DURABLE_UNKNOWN_VOCABULARY,
  SESSION_STORE_VERSION,
  SessionStoreError,
  type PendingIntent,
  type SessionFrame,
  type SessionHeader,
  type SessionProjection,
  type SessionStoreState,
} from "./store";
import { projectSessionFrames } from "./store";

export type SqlitePragmaName = "journal_mode" | "synchronous" | "busy_timeout";

const PRAGMA_READ: Readonly<Record<SqlitePragmaName, string>> = Object.freeze({
  journal_mode: "PRAGMA journal_mode",
  synchronous: "PRAGMA synchronous",
  busy_timeout: "PRAGMA busy_timeout",
});

const PRAGMA_SET_STATEMENTS = Object.freeze({
  journalMode: "PRAGMA journal_mode = WAL",
  synchronous: "PRAGMA synchronous = FULL",
  busyTimeout: "PRAGMA busy_timeout = 2000",
});

/** PRAGMA 名只能来自枚举；SQL 语句全部是常量，绝不拼接外部输入。 */
export function applyStoragePragmas(db: Database): void {
  db.exec(PRAGMA_SET_STATEMENTS.journalMode);
  db.exec(PRAGMA_SET_STATEMENTS.synchronous);
  db.exec(PRAGMA_SET_STATEMENTS.busyTimeout);
}

export function readPragma(db: Database, name: string): string | number {
  const statement = Object.prototype.hasOwnProperty.call(PRAGMA_READ, name)
    ? PRAGMA_READ[name as SqlitePragmaName]
    : undefined;
  if (statement === undefined) throw new SessionStoreError("SESSION_INVALID_PRAGMA", "SQLITE_PRAGMA_NOT_ALLOWED");
  const row = db.query(statement).get() as Record<string, unknown> | undefined;
  const value = row?.[name];
  return typeof value === "number" ? value : String(value ?? "");
}

export function hasTable(db: Database, name: string): boolean {
  const row = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  return row !== null && row !== undefined;
}

export function metaValue(db: Database, key: string): string | undefined {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value;
}

export function currentVersion(db: Database): number {
  if (!hasTable(db, "meta")) return 0;
  const raw = metaValue(db, "version");
  return raw === undefined ? 0 : Number(raw);
}

export function readFrames(db: Database): { frames: SessionFrame[]; badLines: number } {
  if (!hasTable(db, "frames")) return { frames: [], badLines: 0 };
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

export interface PendingRow extends PendingIntent {
  readonly status: string;
}

export function readPending(db: Database): PendingRow[] {
  if (!hasTable(db, "pending")) return [];
  const rows = db.query("SELECT id, payload, status FROM pending ORDER BY rowid").all() as Array<{
    id: string;
    payload: string;
    status: string;
  }>;
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    frame: JSON.parse(row.payload) as SessionFrame,
  }));
}

export function readHeader(db: Database, sessionId: string, createdAt: () => string): SessionHeader {
  if (!hasTable(db, "meta")) return createHeader(sessionId, createdAt());
  return {
    format: "zeta-session-store",
    version: currentVersion(db),
    sessionId: metaValue(db, "session_id") ?? sessionId,
    createdAt: metaValue(db, "created_at") ?? createdAt(),
  };
}

export function readState(db: Database): SessionStoreState {
  const version = currentVersion(db);
  if (version !== SESSION_STORE_VERSION || readFrames(db).badLines > 0) return "readonly";
  if (!hasTable(db, "pending")) return "ready";
  const row = db.query("SELECT count(*) AS n FROM pending WHERE status = 'inflight'").get() as { n: number };
  return row.n > 0 ? DURABLE_UNKNOWN_VOCABULARY.sessionUnknown : "ready";
}

export function readProjection(db: Database, fromId: string | undefined, badLines: number): SessionProjection {
  const { frames } = readFrames(db);
  return projectSessionFrames(frames, { ...(fromId === undefined ? {} : { fromId }), badLines });
}

export function frameCount(db: Database): number {
  const row = db.query("SELECT count(*) AS n FROM frames").get() as { n: number };
  return row.n;
}

export function hasFrame(db: Database, id: string): boolean {
  return db.query("SELECT 1 AS hit FROM frames WHERE id = ?").get(id) !== null;
}

export function rootId(db: Database, leafId: string | null): string | null {
  if (leafId !== null) return leafId;
  if (!hasTable(db, "frames")) return null;
  const row = db.query("SELECT id FROM frames ORDER BY seq DESC LIMIT 1").get() as { id: string } | undefined;
  return row?.id ?? null;
}

export function nextSeq(db: Database): number {
  const row = db.query("SELECT max(seq) AS seq FROM frames").get() as { seq: number | null };
  return (row.seq ?? 0) + 1;
}

export function assertReadableState(db: Database, isClosed: boolean): void {
  if (isClosed) throw new SessionStoreError("SESSION_CLOSED", "SessionStore 已关闭");
  const current = readState(db);
  if (current === "readonly") throw new SessionStoreError("SESSION_READONLY", "存储版本不受支持，保持只读");
  if (current === DURABLE_UNKNOWN_VOCABULARY.sessionUnknown) {
    throw new SessionStoreError(
      "SESSION_STATE_UNKNOWN_OUTCOME",
      describeUnknownOutcome("未知写入结果，须先 recover() 并对账")
    );
  }
}
