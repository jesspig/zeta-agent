import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { CompactionLineage, SemanticRecap } from "@zeta-agent/agent-framework";
import { createHeader, SESSION_STORE_VERSION, type SessionFrame, type SessionHeader } from "./store";
import { parseJsonl } from "./jsonl-parse";

export type JsonlRecord =
  | { readonly type: "header"; readonly header: SessionHeader }
  | { readonly type: "frame"; readonly frame: SessionFrame }
  | { readonly type: "pending"; readonly id: string; readonly frame: SessionFrame }
  | { readonly type: "ack"; readonly id: string }
  | { readonly type: "cancel"; readonly id: string };

export function appendRecord(path: string, record: JsonlRecord): void {
  const fd = openSync(path, "a");
  try {
    writeSync(fd, JSON.stringify(record) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function atomicWrite(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  const fd = openSync(temp, "w");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function toCurrentFrame(frame: SessionFrame, seq: number, createdAt: string): SessionFrame {
  const base = {
    id: frame.id,
    seq,
    parentId: frame.parentId ?? null,
    createdAt,
  };
  if (frame.kind === "message") return { ...base, kind: "message", message: frame.message };
  if (frame.kind === "recap") {
    const recap: SemanticRecap = frame.recap;
    const lineage: CompactionLineage =
      frame.lineage ?? { threshold: 0, recap, uris: [...(frame.uris ?? [])], preTokenCount: 0 };
    return { ...base, kind: "recap", recap, uris: [...(frame.uris ?? [])], lineage };
  }
  return { ...base, kind: frame.kind, fromId: frame.fromId ?? frame.parentId ?? null };
}

export interface MigrateSessionJsonlResult {
  readonly header: SessionHeader;
  readonly frames: readonly SessionFrame[];
  readonly badLines: number;
  readonly migrated: boolean;
}

/** 纯迁移函数：v0 裸 frame 行升级为 v1 header + frame；坏行不参与迁移。 */
export function migrateSessionJsonl(text: string, sessionId = "zeta-session"): MigrateSessionJsonlResult {
  const snapshot = parseJsonl(text);
  const createdAt = snapshot.header?.createdAt ?? new Date(0).toISOString();
  const header = createHeader(snapshot.header?.sessionId ?? sessionId, createdAt);
  const frames = snapshot.frames.map((frame, index) => toCurrentFrame(frame, index + 1, createdAt));
  return {
    header,
    frames,
    badLines: snapshot.badLines,
    migrated: snapshot.header === undefined || snapshot.header.version < SESSION_STORE_VERSION || snapshot.legacy,
  };
}
