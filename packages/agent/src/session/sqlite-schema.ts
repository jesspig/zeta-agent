import { mkdirSync } from "node:fs";
import { Database } from "bun:sqlite";
import { dirname } from "node:path";
import {
  createHeader,
  SESSION_STORE_VERSION,
  SessionStoreError,
  type SessionHeader,
  type SessionStore,
  type SessionStoreOptions,
} from "./store";

export interface SqliteSessionStoreOptions extends SessionStoreOptions {
  readonly rootFrameId?: string;
}

export interface SqliteSessionStore extends SessionStore {
  pragma(name: string): string | number;
  frameCount(): number;
}

export function createDirectory(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}

export function setMeta(db: Database, key: string, value: string): void {
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value
  );
}

export function classify(error: unknown, phase: "lease" | "pending" | "before" | "frame"): SessionStoreError {
  if (error instanceof SessionStoreError) return error;
  if (phase === "lease" || phase === "pending" || phase === "before") {
    return new SessionStoreError("SESSION_RETRYABLE", `写入未提交：${String(error)}`);
  }
  return new SessionStoreError("SESSION_UNKNOWN_OUTCOME", `提交结果未知：${String(error)}`);
}

export function ensureLeaseTable(db: Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS leases (" +
      "generation INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL, token TEXT NOT NULL)"
  );
}

export function initializeSchema(db: Database, sessionId: string, createdAt: string): SessionHeader {
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.exec(
    "CREATE TABLE IF NOT EXISTS frames (" +
      "id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, parent_id TEXT, kind TEXT NOT NULL, " +
      "payload TEXT NOT NULL, created_at TEXT NOT NULL)"
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS pending (" +
      "id TEXT PRIMARY KEY, frame_id TEXT NOT NULL, payload TEXT NOT NULL, " +
      "status TEXT NOT NULL DEFAULT 'inflight')"
  );
  const header = createHeader(sessionId, createdAt);
  setMeta(db, "version", String(header.version));
  setMeta(db, "session_id", header.sessionId);
  setMeta(db, "created_at", header.createdAt);
  return header;
}

export function initializeOn(db: Database, sessionId: string, createdAt: string): void {
  ensureLeaseTable(db);
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.exec(
    "CREATE TABLE IF NOT EXISTS frames (" +
      "id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, parent_id TEXT, kind TEXT NOT NULL, " +
      "payload TEXT NOT NULL, created_at TEXT NOT NULL)"
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS pending (" +
      "id TEXT PRIMARY KEY, frame_id TEXT NOT NULL, payload TEXT NOT NULL, " +
      "status TEXT NOT NULL DEFAULT 'inflight')"
  );
  setMeta(db, "version", String(SESSION_STORE_VERSION));
  setMeta(db, "session_id", sessionId);
  setMeta(db, "created_at", createdAt);
}
