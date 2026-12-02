import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { CompactionLineage, SemanticRecap } from "@zeta-agent/agent-framework";
import {
  assertSessionFrame,
  createFrameId,
  createHeader,
  describeUnknownOutcome,
  DURABLE_UNKNOWN_VOCABULARY,
  isSessionFrame,
  isSupportedSchemaVersion,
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

type JsonlRecord =
  | { readonly type: "header"; readonly header: SessionHeader }
  | { readonly type: "frame"; readonly frame: SessionFrame }
  | { readonly type: "pending"; readonly id: string; readonly frame: SessionFrame }
  | { readonly type: "ack"; readonly id: string }
  | { readonly type: "cancel"; readonly id: string };

interface JsonlSnapshot {
  header: SessionHeader | undefined;
  frames: SessionFrame[];
  pending: PendingIntent[];
  acks: Set<string>;
  cancelled: Set<string>;
  badLines: number;
  legacy: boolean;
}


export function emptySnapshot(): JsonlSnapshot {
  return { header: undefined, frames: [], pending: [], acks: new Set(), cancelled: new Set(), badLines: 0, legacy: false };
}

export function isLegacyFrame(value: Record<string, unknown>): boolean {
  return (
    typeof value.id === "string" &&
    (value.parentId === null || typeof value.parentId === "string") &&
    (value.kind === "message" || value.kind === "recap" || value.kind === "fork" || value.kind === "truncate") &&
    isSupportedSchemaVersion(value.schemaVersion) &&
    typeof value.seq !== "number"
  );
}

export function parseJsonl(text: string): JsonlSnapshot {
  const snapshot: JsonlSnapshot = emptySnapshot();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      snapshot.badLines += 1;
      continue;
    }
    if (typeof value !== "object" || value === null) {
      snapshot.badLines += 1;
      continue;
    }
    const record = value as Record<string, unknown>;
    if (record.type === "header") {
      const header = record.header as SessionHeader | undefined;
      if (
        header === undefined ||
        typeof header.version !== "number" ||
        typeof header.sessionId !== "string" ||
        !isSupportedSchemaVersion((header as unknown as Record<string, unknown>).schemaVersion)
      ) {
        snapshot.badLines += 1;
        continue;
      }
      snapshot.header = header;
    } else if (record.type === "frame" || record.type === "pending") {
      const frame = record.frame;
      if (!isSessionFrame(frame)) {
        snapshot.badLines += 1;
        continue;
      }
      if (record.type === "frame") snapshot.frames.push(frame);
      else if (typeof record.id === "string") snapshot.pending.push({ id: record.id, frame });
      else snapshot.badLines += 1;
    } else if (record.type === "ack") {
      if (typeof record.id === "string") snapshot.acks.add(record.id);
      else snapshot.badLines += 1;
    } else if (record.type === "cancel") {
      if (typeof record.id === "string") snapshot.cancelled.add(record.id);
      else snapshot.badLines += 1;
    } else if (isSessionFrame(record) || isLegacyFrame(record)) {
      snapshot.legacy = true;
      snapshot.frames.push(record as unknown as SessionFrame);
    } else {
      snapshot.badLines += 1;
    }
  }
  return snapshot;
}


export function serializeRecords(records: readonly JsonlRecord[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
}
