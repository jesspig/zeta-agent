import { existsSync, readFileSync } from "node:fs";
import {
  createHeader,
  DURABLE_UNKNOWN_VOCABULARY,
  SESSION_STORE_VERSION,
  type SessionFrame,
  type SessionHeader,
  type SessionStoreState,
} from "./store";
import { emptySnapshot, parseJsonl, type JsonlSnapshot } from "./jsonl-parse";

export interface JsonlViewOptions {
  readonly path: string;
  readonly sessionId: string;
  readonly now: () => number;
  readonly rootFrameId?: string;
}

export interface JsonlViewHandle {
  snapshot(): JsonlSnapshot;
  header(): SessionHeader;
  state(): SessionStoreState;
  refresh(): void;
  rootId(): string | null;
  advance(frame: SessionFrame): void;
  close(): void;
}

interface LoadedView {
  header: SessionHeader;
  snapshot: JsonlSnapshot;
  state: SessionStoreState;
}

export function createJsonlView(options: JsonlViewOptions): JsonlViewHandle {
  const { path, sessionId, now } = options;
  let leafId: string | null = options.rootFrameId ?? null;
  let closed = false;

  function readSnapshot(): JsonlSnapshot {
    return existsSync(path) ? parseJsonl(readFileSync(path, "utf8")) : emptySnapshot();
  }

  function classify(snapshot: JsonlSnapshot, fallbackHeader: SessionHeader): LoadedView {
    const header = snapshot.header ?? fallbackHeader;
    if (header.version !== SESSION_STORE_VERSION || snapshot.badLines > 0) {
      return { header, snapshot, state: "readonly" };
    }
    const unresolved = snapshot.pending.some(
      (intent) => !snapshot.acks.has(intent.id) && !snapshot.cancelled.has(intent.id)
    );
    return {
      header,
      snapshot,
      state: unresolved ? DURABLE_UNKNOWN_VOCABULARY.sessionUnknown : "ready",
    };
  }

  const fallback = createHeader(sessionId, new Date(now()).toISOString());
  let loaded: LoadedView = classify(readSnapshot(), fallback);

  function refresh(): void {
    if (closed) return;
    loaded = classify(readSnapshot(), loaded.header);
  }

  function rootId(): string | null {
    return leafId ?? loaded.snapshot.frames.at(-1)?.id ?? null;
  }

  return {
    snapshot: () => loaded.snapshot,
    header: () => loaded.header,
    state() {
      refresh();
      return loaded.state;
    },
    refresh,
    rootId,
    advance(frame: SessionFrame) {
      leafId = frame.id;
    },
    close() {
      closed = true;
    },
  };
}
