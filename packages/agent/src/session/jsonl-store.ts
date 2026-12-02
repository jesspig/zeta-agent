import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { atomicWriteFileSync } from "@zeta-agent/security";
import type { CompactionLineage, SemanticRecap } from "@zeta-agent/agent-framework";
import {
  assertSessionFrame,
  createFrameId,
  createHeader,
  describeUnknownOutcome,
  leaseLockKey,
  projectSessionFrames,
  SESSION_STORE_VERSION,
  SessionStoreError,
  withPathLock,
  type AppendReceipt,
  type MigrationResult,
  type RecapOptions,
  type RecoveryResult,
  type SessionFrame,
  type SessionProjection,
  type SessionStore,
  type SessionStoreOptions,
} from "./store";
import { parseJsonl, serializeRecords } from "./jsonl-parse";
import { createJsonlCommit } from "./jsonl-commit";
import { createJsonlLease } from "./jsonl-lease";
import { createJsonlView } from "./jsonl-view";

export interface JsonlSessionStoreOptions extends SessionStoreOptions {
  readonly rootFrameId?: string;
}

export function createJsonlSessionStore(options: JsonlSessionStoreOptions): SessionStore {
  const path = resolve(options.path);
  const now = options.now ?? Date.now;
  const idFactory = options.idFactory ?? createFrameId;
  const createdAt = (): string => new Date(now()).toISOString();
  const defaultSessionId = options.sessionId ?? "zeta-session";
  const view = createJsonlView({ path, sessionId: defaultSessionId, now, rootFrameId: options.rootFrameId });
  const lease = createJsonlLease({
    path,
    leaseOwner: options.leaseOwner ?? `${process.pid}:${createFrameId()}`,
    leaseTtlMs: options.leaseTtlMs ?? 2_000,
    retryMs: options.retryMs ?? 500,
    now,
    faults: options.faults,
  });
  const commit = createJsonlCommit({ path, faults: options.faults, idFactory });
  const versionAtOpen = existsSync(path) ? (parseJsonl(readFileSync(path, "utf8")).header?.version ?? 0) : 0;
  let closed = false;

  function assertWritable(): void {
    if (closed) throw new SessionStoreError("SESSION_CLOSED", "SessionStore 已关闭");
    const current = view.state();
    if (current === "readonly") {
      throw new SessionStoreError("SESSION_READONLY", "存储版本不受支持，保持只读");
    }
    if (current === "unknown-outcome") {
      throw new SessionStoreError(
        "SESSION_STATE_UNKNOWN_OUTCOME",
        describeUnknownOutcome("未知写入结果，须先 recover() 并对账")
      );
    }
  }

  function nextSeq(): number {
    return view.snapshot().frames.reduce((max, frame) => Math.max(max, frame.seq), 0) + 1;
  }

  function buildFrame(kind: SessionFrame["kind"], parentId: string | null, extras: Record<string, unknown>): SessionFrame {
    const frame = { id: idFactory(), seq: nextSeq(), parentId, createdAt: createdAt(), kind, ...extras };
    assertSessionFrame(frame);
    return frame;
  }

  async function appendFrame(frame: SessionFrame, advanceLeaf = true): Promise<AppendReceipt> {
    let committedFrame = frame;
    await withPathLock(leaseLockKey(path, options.writerId), async () => {
      assertWritable();
      await lease.acquireLeaseWithFault();
      try {
        view.refresh();
        committedFrame = {
          ...frame,
          seq: nextSeq(),
          parentId: advanceLeaf ? view.rootId() : frame.parentId,
        };
        await commit.commit([committedFrame]);
        if (advanceLeaf) view.advance(committedFrame);
      } finally {
        lease.releaseLease();
        view.refresh();
        if (
          advanceLeaf &&
          view.snapshot().frames.some((item) => item.id === committedFrame.id)
        ) {
          view.advance(committedFrame);
        }
      }
    });
    return { frameId: committedFrame.id, seq: committedFrame.seq, outcome: "committed" };
  }

  async function appendMarker(kind: "fork" | "truncate", parentId: string, fromId: string | null): Promise<string> {
    const receipt = await appendFrame(buildFrame(kind, parentId, { fromId }), false);
    return receipt.frameId;
  }

  const store: SessionStore = {
    get header() {
      return view.header();
    },
    get version() {
      return view.header().version;
    },
    get state() {
      return view.state();
    },
    get sessionId() {
      return view.header().sessionId;
    },
    append(message) {
      return appendFrame(buildFrame("message", view.rootId(), { message }));
    },
    appendRecap(recap: SemanticRecap, uris: readonly string[], recapOptions?: RecapOptions) {
      const lineage: CompactionLineage = {
        threshold: recapOptions?.threshold ?? 0,
        recap,
        uris: [...uris],
        preTokenCount: recapOptions?.preTokenCount ?? 0,
      };
      return appendFrame(buildFrame("recap", view.rootId(), { recap, uris: [...uris], lineage }));
    },
    projection(projOptions?: { readonly fromId?: string }): SessionProjection {
      view.refresh();
      const snapshot = view.snapshot();
      const fromId = projOptions?.fromId ?? view.rootId() ?? undefined;
      return projectSessionFrames(snapshot.frames, {
        ...(fromId === undefined ? {} : { fromId }),
        badLines: snapshot.badLines,
      });
    },
    resume(frameId) {
      if (!view.snapshot().frames.some((frame) => frame.id === frameId)) {
        throw new SessionStoreError("SESSION_FRAME_NOT_FOUND", `frame 不存在：${frameId}`);
      }
      return createJsonlSessionStore({ ...options, rootFrameId: frameId, idFactory });
    },
    async fork(fromId) {
      view.refresh();
      const parentId = fromId ?? view.rootId();
      const markerId = await appendMarker("fork", parentId ?? "", parentId);
      return createJsonlSessionStore({ ...options, rootFrameId: markerId, idFactory });
    },
    async truncate(frameId) {
      if (!view.snapshot().frames.some((frame) => frame.id === frameId)) {
        throw new SessionStoreError("SESSION_FRAME_NOT_FOUND", `frame 不存在：${frameId}`);
      }
      const markerId = await appendMarker("truncate", frameId, frameId);
      return createJsonlSessionStore({ ...options, rootFrameId: markerId, idFactory });
    },
    clone(destination) {
      const snapshot = view.snapshot();
      const target = resolve(destination);
      if (target === path) throw new SessionStoreError("SESSION_INVALID_FRAME", "clone 目的地不能与源相同");
      const idMap = new Map(snapshot.frames.map((frame) => [frame.id, idFactory()]));
      const clonedFrames = snapshot.frames.map((frame, index) => {
        const base = {
          id: idMap.get(frame.id)!,
          seq: index + 1,
          parentId: frame.parentId === null ? null : (idMap.get(frame.parentId) ?? null),
          createdAt: createdAt(),
        };
        if (frame.kind === "message") return { ...base, kind: "message", message: frame.message } as SessionFrame;
        if (frame.kind === "recap") {
          return { ...base, kind: "recap", recap: frame.recap, uris: frame.uris, lineage: frame.lineage } as SessionFrame;
        }
        return { ...base, kind: frame.kind, fromId: frame.fromId } as SessionFrame;
      });
      const header = createHeader(view.header().sessionId, createdAt());
      atomicWriteFileSync(
        target,
        serializeRecords([
          { type: "header", header },
          ...clonedFrames.map((frame) => ({ type: "frame" as const, frame })),
        ])
      );
      return createJsonlSessionStore({ ...options, path: target, rootFrameId: clonedFrames.at(-1)?.id });
    },
    async recover(): Promise<RecoveryResult> {
      if (closed) throw new SessionStoreError("SESSION_CLOSED", "SessionStore 已关闭");
      return withPathLock(leaseLockKey(path, options.writerId), async () => {
        await lease.acquireLeaseWithFault();
        try {
          const snapshot = view.snapshot();
          const committed: string[] = [];
          const retryable: string[] = [];
          const frameIds = new Set(snapshot.frames.map((frame) => frame.id));
          for (const intent of snapshot.pending) {
            if (snapshot.acks.has(intent.id) || snapshot.cancelled.has(intent.id)) {
              if (snapshot.cancelled.has(intent.id)) retryable.push(intent.frame.id);
              continue;
            }
            if (frameIds.has(intent.frame.id)) committed.push(intent.frame.id);
            else retryable.push(intent.frame.id);
            commit.appendRecord({ type: "ack", id: intent.id });
          }
          view.refresh();
          return { state: view.state(), committed, retryable, badLines: snapshot.badLines };
        } finally {
          lease.releaseLease();
          view.refresh();
        }
      });
    },
    lease() {
      return lease.current();
    },
    pendingIntents() {
      view.refresh();
      const snapshot = view.snapshot();
      return snapshot.pending
        .filter((intent) => !snapshot.acks.has(intent.id) && !snapshot.cancelled.has(intent.id))
        .map((intent) => ({ ...intent }));
    },
    migrate(): MigrationResult {
      const from = versionAtOpen;
      const snapshot = view.snapshot();
      if (snapshot.badLines > 0) {
        throw new SessionStoreError("SESSION_INVALID_FRAME", "存在坏 frame，拒绝隐式迁移丢弃数据，须先显式对账");
      }
      if (snapshot.header !== undefined && snapshot.header.version > SESSION_STORE_VERSION) {
        return { from, to: from, migrated: false };
      }
      return { from, to: from, migrated: false };
    },
    close() {
      closed = true;
      view.close();
    },
  };

  return store;
}
