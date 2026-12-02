import type { PendingIntent, SessionFrame, SessionHeader } from "./store";
import { isSessionFrame, isSupportedSchemaVersion } from "./store";

export type JsonlRecord =
  | { readonly type: "header"; readonly header: SessionHeader }
  | { readonly type: "frame"; readonly frame: SessionFrame }
  | { readonly type: "pending"; readonly id: string; readonly frame: SessionFrame }
  | { readonly type: "ack"; readonly id: string }
  | { readonly type: "cancel"; readonly id: string };

export interface JsonlSnapshot {
  header: SessionHeader | undefined;
  frames: SessionFrame[];
  pending: PendingIntent[];
  acks: Set<string>;
  cancelled: Set<string>;
  badLines: number;
}

export function emptySnapshot(): JsonlSnapshot {
  return { header: undefined, frames: [], pending: [], acks: new Set(), cancelled: new Set(), badLines: 0 };
}

/** 唯一的 JSONL 行切分实现，供会话与会话树共用。 */
export function splitJsonlLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

export function parseJsonl(text: string): JsonlSnapshot {
  const snapshot = emptySnapshot();
  for (const line of splitJsonlLines(text)) {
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
    } else {
      snapshot.badLines += 1;
    }
  }
  return snapshot;
}

export function serializeRecords(records: readonly JsonlRecord[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
}
