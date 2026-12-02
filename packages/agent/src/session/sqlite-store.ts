import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import type { CompactionLineage, SemanticRecap } from "@zeta-agent/agent-framework";
import {
  createFrameId,
  SESSION_STORE_VERSION,
  SessionStoreError,
  type AppendReceipt,
  type MigrationResult,
  type RecapOptions,
  type RecoveryResult,
  type SessionFrame,
  type SessionProjection,
} from "./store";
import { createSqliteAppend } from "./sqlite-append";
import { createSqliteLease } from "./sqlite-lease";
import {
  applyStoragePragmas,
  assertReadableState,
  currentVersion,
  frameCount,
  hasFrame,
  hasTable,
  readHeader,
  readPragma,
  readProjection,
  readState,
  readFrames,
  readPending,
} from "./sqlite-read";
import {
  createDirectory,
  ensureLeaseTable,
  initializeOn,
  initializeSchema,
  type SqliteSessionStore,
  type SqliteSessionStoreOptions,
} from "./sqlite-schema";
export type { SqliteSessionStore, SqliteSessionStoreOptions } from "./sqlite-schema";

export function createSqliteSessionStore(options: SqliteSessionStoreOptions): SqliteSessionStore {
  const path = resolve(options.path);
  createDirectory(path);
  const db = new Database(path);
  applyStoragePragmas(db);
  const versionAtOpen = currentVersion(db);
  if (versionAtOpen <= SESSION_STORE_VERSION) ensureLeaseTable(db);
  if (versionAtOpen === 0 && !hasTable(db, "meta")) {
    const createdAt = new Date((options.now ?? Date.now)()).toISOString();
    initializeSchema(db, options.sessionId ?? "zeta-session", createdAt);
  }

  const now = options.now ?? Date.now;
  const idFactory = options.idFactory ?? createFrameId;
  const createdAt = (): string => new Date(now()).toISOString();
  const leaseOwner = options.leaseOwner ?? `${process.pid}:${createFrameId()}`;
  const leaseTtlMs = options.leaseTtlMs ?? 2_000;
  const lease = createSqliteLease({
    db,
    faults: options.faults,
    leaseOwner,
    leaseTtlMs,
    retryMs: options.retryMs ?? 500,
    now,
  });
  let closed = false;
  const assertWritable = (): void => assertReadableState(db, closed);
  const appender = createSqliteAppend({
    db,
    path,
    writerId: options.writerId,
    faults: options.faults,
    idFactory,
    createdAt,
    rootFrameId: options.rootFrameId,
    lease,
    assertWritable,
  });

  function view(rootFrameId: string): SqliteSessionStore {
    return createSqliteSessionStore({ ...options, rootFrameId, idFactory, leaseOwner });
  }

  const store: SqliteSessionStore = {
    get header() {
      return readHeader(db, options.sessionId ?? "zeta-session", createdAt);
    },
    get version() {
      return currentVersion(db);
    },
    get state() {
      return readState(db);
    },
    get sessionId() {
      return readHeader(db, options.sessionId ?? "zeta-session", createdAt).sessionId;
    },
    pragma(name) {
      return readPragma(db, name);
    },
    frameCount() {
      return frameCount(db);
    },
    append(message) {
      try {
        assertWritable();
        return appender.enqueue(appender.buildFrame("message", appender.rootId(), { message }));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    appendRecap(recap: SemanticRecap, uris: readonly string[], recapOptions?: RecapOptions) {
      try {
        assertWritable();
        const lineage: CompactionLineage = {
          threshold: recapOptions?.threshold ?? 0,
          recap,
          uris: [...uris],
          preTokenCount: recapOptions?.preTokenCount ?? 0,
        };
        return appender.enqueue(
          appender.buildFrame("recap", appender.rootId(), { recap, uris: [...uris], lineage })
        );
      } catch (error) {
        return Promise.reject(error);
      }
    },
    projection(projOptions?: { readonly fromId?: string }): SessionProjection {
      const fromId = projOptions?.fromId ?? appender.rootId() ?? undefined;
      const { badLines } = readFrames(db);
      return readProjection(db, fromId, badLines);
    },
    resume(frameId) {
      if (!hasFrame(db, frameId)) throw new SessionStoreError("SESSION_FRAME_NOT_FOUND", `frame 不存在：${frameId}`);
      return view(frameId);
    },
    async fork(fromId) {
      assertWritable();
      const parentId = fromId ?? appender.rootId();
      const receipt = await appender.enqueue(
        appender.buildFrame("fork", parentId, { fromId: parentId }),
        false
      );
      return view(receipt.frameId);
    },
    async truncate(frameId) {
      assertWritable();
      if (!hasFrame(db, frameId)) throw new SessionStoreError("SESSION_FRAME_NOT_FOUND", `frame 不存在：${frameId}`);
      const receipt = await appender.enqueue(
        appender.buildFrame("truncate", frameId, { fromId: frameId }),
        false
      );
      return view(receipt.frameId);
    },
    clone(destination) {
      const target = resolve(destination);
      if (target === path) throw new SessionStoreError("SESSION_INVALID_FRAME", "clone 目的地不能与源相同");
      createDirectory(target);
      const cloneDb = new Database(target);
      try {
        applyStoragePragmas(cloneDb);
        initializeOn(cloneDb, this.sessionId, createdAt());
        const { frames } = readFrames(db);
        const idMap = new Map(frames.map((frame) => [frame.id, idFactory()]));
        cloneDb.exec("BEGIN IMMEDIATE");
        try {
          frames.forEach((frame, index) => {
            const cloned: SessionFrame = {
              ...frame,
              id: idMap.get(frame.id)!,
              seq: index + 1,
              parentId: frame.parentId === null ? null : (idMap.get(frame.parentId) ?? null),
              createdAt: createdAt(),
            };
            cloneDb
              .query("INSERT INTO frames (id, seq, parent_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)")
              .run(cloned.id, cloned.seq, cloned.parentId, cloned.kind, JSON.stringify(cloned), cloned.createdAt);
          });
          cloneDb.exec("COMMIT");
        } catch (error) {
          cloneDb.exec("ROLLBACK");
          throw error;
        }
      } finally {
        cloneDb.close();
      }
      return createSqliteSessionStore({ ...options, path: target, rootFrameId: undefined });
    },
    recover(): Promise<RecoveryResult> {
      if (closed) throw new SessionStoreError("SESSION_CLOSED", "SessionStore 已关闭");
      return appender.recover();
    },
    lease() {
      return lease.current();
    },
    pendingIntents() {
      return readPending(db);
    },
    migrate(): MigrationResult {
      const from = versionAtOpen;
      if (from > SESSION_STORE_VERSION) return { from, to: from, migrated: false };
      return { from, to: currentVersion(db), migrated: false };
    },
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };

  return store;
}
