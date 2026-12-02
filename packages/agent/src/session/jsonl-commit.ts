import { closeSync, fsyncSync, openSync, writeSync } from "node:fs";
import { SessionStoreError, type SessionFrame, type SessionStoreOptions } from "./store";
import { serializeRecords, type JsonlRecord } from "./jsonl-parse";

export interface JsonlCommitOptions {
  readonly path: string;
  readonly faults?: SessionStoreOptions["faults"];
  readonly idFactory: () => string;
}

export interface JsonlCommitHandle {
  commit(batch: readonly SessionFrame[]): Promise<void>;
  appendRecord(record: JsonlRecord): void;
}

/** pending → frame → ack 的提交过程与状态都封闭在本模块。 */
export function createJsonlCommit(options: JsonlCommitOptions): JsonlCommitHandle {
  const { path, faults, idFactory } = options;

  function appendRecord(record: JsonlRecord): void {
    const fd = openSync(path, "a");
    try {
      writeSync(fd, serializeRecords([record]));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  async function commit(batch: readonly SessionFrame[]): Promise<void> {
    const pendingId = idFactory();
    try {
      appendRecord({ type: "pending", id: pendingId, frame: batch[0]! });
    } catch (error) {
      throw new SessionStoreError("SESSION_RETRYABLE", `pending 写入失败：${String(error)}`);
    }
    try {
      await faults?.beforeCommit?.(batch);
    } catch (error) {
      appendRecord({ type: "cancel", id: pendingId });
      throw new SessionStoreError("SESSION_RETRYABLE", `提交前失败：${String(error)}`);
    }
    try {
      await faults?.duringCommit?.(batch);
      for (const frame of batch) appendRecord({ type: "frame", frame });
      await faults?.afterCommit?.(batch);
      appendRecord({ type: "ack", id: pendingId });
    } catch (error) {
      if (error instanceof SessionStoreError) throw error;
      throw new SessionStoreError("SESSION_UNKNOWN_OUTCOME", `提交结果未知：${String(error)}`);
    }
  }

  return { commit, appendRecord };
}
