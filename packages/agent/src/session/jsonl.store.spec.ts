import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonlSessionStore } from "./jsonl-store";
import { parseJsonl, splitJsonlLines } from "./jsonl-parse";
import type { AgentMessage } from "@zeta-agent/agent-framework";
import { runSessionStoreConformance, type ConformanceFactoryOptions } from "./store.conformance.spec";
import { SESSION_STORE_FORMAT, SESSION_STORE_VERSION } from "./store";

const dirs: string[] = [];
function tempPath(name = "session.jsonl"): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-jsonl-store-"));
  dirs.push(dir);
  return join(dir, name);
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

let primaryPath: string | undefined;
beforeEach(() => {
  primaryPath = undefined;
});
function create(options?: ConformanceFactoryOptions) {
  primaryPath ??= tempPath();
  return createJsonlSessionStore({
    path: options?.destination ?? primaryPath,
    sessionId: options?.sessionId,
    faults: options?.faults,
    writerId: options?.writerId,
    leaseOwner: options?.leaseOwner,
    leaseTtlMs: options?.leaseTtlMs,
    retryMs: options?.retryMs,
    now: options?.now,
  });
}
const factory = Object.assign(create, {
  destination: () => join(primaryPath ?? tempPath(), "..", "clone.jsonl"),
  seedBadFrame: () => {
    const path = primaryPath ?? tempPath();
    appendFileSync(path, '{"type":"frame","frame":{"id":"torn"\n');
    appendFileSync(path, "not-json\n");
  },
});

runSessionStoreConformance("JSONL", factory);

describe("T-11 JSONL SessionStore 专项", () => {
  test("坏行/截断行/未知 schemaVersion 强制 readonly，不被静默跳过或重写", async () => {
    const path = tempPath();
    const store = createJsonlSessionStore({ path, sessionId: "bad-lines" });
    await store.append({ role: "user", content: "good" } satisfies AgentMessage);
    appendFileSync(path, '{"type":"frame","frame":{"id":"torn"\n');
    appendFileSync(path, "this-is-not-json\n");
    appendFileSync(
      path,
      JSON.stringify({
        type: "frame",
        frame: {
          id: "future",
          seq: 2,
          parentId: null,
          createdAt: "future",
          schemaVersion: SESSION_STORE_VERSION + 1,
          kind: "message",
          message: { role: "user", content: "future" },
        },
      }) + "\n"
    );
    const raw = readFileSync(path, "utf8");

    const reopened = createJsonlSessionStore({ path });
    expect(reopened.state).toBe("readonly");
    expect(reopened.projection().badLines).toBe(3);
    expect(reopened.projection().messages.map((item) => item.content)).toEqual(["good"]);
    await expect(reopened.append({ role: "user", content: "blocked" })).rejects.toMatchObject({
      code: "SESSION_READONLY",
    });
    expect(() => reopened.migrate()).toThrow("坏 frame");

    const recovery = await reopened.recover();
    expect(recovery.badLines).toBe(3);
    expect(recovery.state).toBe("readonly");
    // recover 不得静默丢弃坏 frame：原始字节保持完整，unknown 只对 pending 生效。
    expect(readFileSync(path, "utf8")).toBe(raw);

    store.close();
    reopened.close();
  });

  test("v0 旧格式与裸 frame 不迁移：保持只读、原字节不被改写", async () => {
    const path = tempPath();
    const legacy = [
      JSON.stringify({
        type: "header",
        header: { format: SESSION_STORE_FORMAT, version: 0, sessionId: "legacy", createdAt: "old" },
      }),
      JSON.stringify({
        id: "legacy-1",
        parentId: null,
        kind: "message",
        message: { role: "user", content: "legacy-message" },
      }),
    ].join("\n") + "\n";
    writeFileSync(path, legacy);

    const store = createJsonlSessionStore({ path });
    expect(store.version).toBe(0);
    expect(store.state).toBe("readonly");
    expect(store.projection().badLines).toBe(1);
    expect(store.projection().messages).toEqual([]);
    expect(() => store.migrate()).toThrow("坏 frame");
    await expect(store.append({ role: "assistant", content: "new" })).rejects.toMatchObject({
      code: "SESSION_READONLY",
    });
    expect(readFileSync(path, "utf8")).toBe(legacy);
    store.close();
  });

  test("JSONL 行切分只有一份实现，裸 frame 计入坏行而非被迁移", () => {
    expect(splitJsonlLines("\n\n")).toEqual([]);
    const snapshot = parseJsonl(
      JSON.stringify({ id: "a", parentId: null, kind: "message", message: { role: "user", content: "x" } })
    );
    expect(snapshot.badLines).toBe(1);
    expect(snapshot.frames).toEqual([]);
  });

  test("未来版本保持只读且不改写文件", async () => {
    const path = tempPath();
    const raw = JSON.stringify({
      type: "header",
      header: {
        format: SESSION_STORE_FORMAT,
        version: SESSION_STORE_VERSION + 99,
        sessionId: "future",
        createdAt: "future",
      },
    }) + "\n";
    writeFileSync(path, raw);
    const store = createJsonlSessionStore({ path });
    expect(store.state).toBe("readonly");
    await expect(store.append({ role: "user", content: "blocked" })).rejects.toMatchObject({
      code: "SESSION_READONLY",
    });
    expect(readFileSync(path, "utf8")).toBe(raw);
    store.close();
  });

  test("租约在写入期间可见，释放后再次可写", async () => {
    const path = tempPath();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = createJsonlSessionStore({
      path,
      leaseOwner: "owner-a",
      faults: {
        beforeCommit: async () => {
          await gate;
        },
      },
    });
    const pending = store.append({ role: "user", content: "leased" });
    await Bun.sleep(0);
    expect(existsSync(`${path}.lease`)).toBe(true);
    expect(store.lease()?.owner).toBe("owner-a");
    release?.();
    await pending;
    expect(existsSync(`${path}.lease`)).toBe(false);
    expect(store.lease()).toBeUndefined();
    store.close();
  });

});
