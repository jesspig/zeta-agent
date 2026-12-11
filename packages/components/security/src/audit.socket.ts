import {
  appendAuditEntry,
  AUDIT_CLIENT_TOKEN_ENV,
  defaultHash,
  fingerprint,
  snapshotAuditEntries,
  type AuditEntry,
  type AuditIntegrityResult,
  type AuditRecord,
  type AuditSink,
  type FinalizedState,
  type HashFn,
} from "./audit";

export type AuditEndpoint = string;

export interface SocketAuditSinkOptions {
  readonly endpoint: AuditEndpoint;
  readonly token?: string;
  readonly queueLimit?: number;
  readonly hash?: HashFn;
}

export interface SocketFinalizeResult {
  readonly ok: boolean;
  readonly revision: number;
  readonly seq: number;
}

export interface SocketAuditSink extends AuditSink {
  readonly transport: "socket";
  readonly endpoint: AuditEndpoint;
  ready(): Promise<void>;
  ackedSeq(): number;
  appendAck(record: AuditRecord): Promise<AuditEntry>;
  flush(): Promise<void>;
  finalizeRemote(revision: number, finalized: FinalizedState): Promise<SocketFinalizeResult>;
  verifyRemote(revision: number): Promise<AuditIntegrityResult>;
  close(): Promise<void>;
}

type WireRequest = { readonly kind: string; readonly id?: string } & Record<string, unknown>;
interface Pending {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
}
interface Writer {
  write(data: string): number;
  end(): void;
}

type Target = { readonly type: "unix"; readonly path: string } | { readonly type: "tcp"; readonly host: string; readonly port: number };

export function parseAuditEndpoint(endpoint: string): Target {
  if (typeof endpoint !== "string" || endpoint.length === 0) throw new Error("INVALID_AUDIT_ENDPOINT");
  if (endpoint.startsWith("unix:")) {
    const path = endpoint.slice("unix:".length);
    if (path.length === 0) throw new Error("INVALID_AUDIT_ENDPOINT");
    return { type: "unix", path };
  }
  const match = /^tcp:([^:]+):(\d+)$/.exec(endpoint);
  if (match === null) throw new Error("INVALID_AUDIT_ENDPOINT");
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("INVALID_AUDIT_ENDPOINT");
  return { type: "tcp", host: match[1]!, port };
}

export function createSocketAuditSink(options: SocketAuditSinkOptions): SocketAuditSink {
  const hash = options.hash ?? defaultHash;
  const queueLimit = options.queueLimit ?? 1024;
  if (!Number.isInteger(queueLimit) || queueLimit < 1) throw new Error("INVALID_AUDIT_QUEUE_LIMIT");
  const endpoint = options.endpoint;
  const target = parseAuditEndpoint(endpoint);
  const token = options.token ?? process.env[AUDIT_CLIENT_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) throw new Error("INVALID_AUDIT_CLIENT_TOKEN");

  const queue: WireRequest[] = [];
  const pending = new Map<string, Pending>();
  const unacked = new Map<string, true>();
  const entries: AuditEntry[] = [];
  let writer: Writer | undefined;
  let nextId = 0;
  let lastAckedSeq = -1;
  let drops = 0;
  let uncertain = false;
  let closed = false;
  let decoderBuffer = "";
  const decoder = new TextDecoder();

  let resolveReady: (() => void) | undefined;
  let rejectReady: ((error: Error) => void) | undefined;
  const readyPromise = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  let readySettled = false;

  const handlers = {
    open(socket: unknown) {
      if (closed) {
        (socket as Writer).end();
        return;
      }
      writer = socket as Writer;
      if (!readySettled) {
        readySettled = true;
        resolveReady?.();
      }
      drain();
    },
    data(_socket: unknown, data: Uint8Array) {
      decoderBuffer += decoder.decode(data, { stream: true });
      let index = decoderBuffer.indexOf("\n");
      while (index >= 0) {
        const line = decoderBuffer.slice(0, index);
        decoderBuffer = decoderBuffer.slice(index + 1);
        index = decoderBuffer.indexOf("\n");
        if (line.length === 0) continue;
        let response: Record<string, unknown>;
        try {
          response = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const id = response.id === undefined ? undefined : String(response.id);
        if (id === undefined) continue;
        const waiter = pending.get(id);
        if (waiter === undefined) continue;
        pending.delete(id);
        if (response.ok === false) waiter.reject(new Error(String(response.error ?? "AUDIT_DAEMON_ERROR")));
        else waiter.resolve(response);
      }
    },
    error(socket: unknown, error: Error) {
      rejectPending(error);
      void socket;
    },
    connectError(socket: unknown, error: Error) {
      if (!readySettled) {
        readySettled = true;
        rejectReady?.(error);
      }
      rejectPending(error);
      void socket;
    },
    close() {
      writer = undefined;
      if (!closed) {
        const queuedAppends = queue.filter((request) => request.kind === "append").length;
        const sentAppends = unacked.size;
        drops += queuedAppends + sentAppends;
        queue.length = 0;
        unacked.clear();
        if (queuedAppends + sentAppends > 0) uncertain = true;
        rejectPending(new Error("AUDIT_DAEMON_DISCONNECTED"));
      }
    },
  };

  function rejectPending(error: Error): void {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }

  function drain(): void {
    if (writer === undefined) return;
    while (queue.length > 0) {
      const request = queue.shift()!;
      if (request.kind === "append" && request.id !== undefined) unacked.set(request.id, true);
      wireWrite(writer, request);
    }
  }

  function wireWrite(targetWriter: Writer, request: WireRequest): void {
    targetWriter.write(`${JSON.stringify(request)}\n`);
  }

  function enqueue(
    request: WireRequest,
    expectReply: boolean
  ): { readonly id: string | undefined; readonly reply: Promise<Record<string, unknown>> | undefined } {
    if (closed) throw new Error("AUDIT_SINK_CLOSED");
    if (queue.length >= queueLimit) {
      drops += 1;
      return { id: undefined, reply: expectReply ? Promise.reject(new Error("AUDIT_QUEUE_FULL")) : undefined };
    }
    let id: string | undefined;
    let reply: Promise<Record<string, unknown>> | undefined;
    if (expectReply) {
      id = `r${(nextId += 1)}`;
      reply = new Promise<Record<string, unknown>>((resolve, reject) => {
        pending.set(id!, { resolve, reject });
      });
    }
    const wire: WireRequest = { ...request, token, ...(id === undefined ? {} : { id }) };
    queue.push(wire);
    drain();
    return { id, reply };
  }

  async function request(payload: WireRequest): Promise<Record<string, unknown>> {
    const { reply } = enqueue(payload, true);
    if (reply === undefined) throw new Error("AUDIT_QUEUE_FULL");
    return reply;
  }

  function enqueueAppend(record: AuditRecord): { readonly reply: Promise<Record<string, unknown>> | undefined } {
    const { id, reply } = enqueue({ kind: "append", record }, true);
    if (id !== undefined && reply !== undefined) {
      void reply.then(
        (response) => {
          if (!unacked.delete(id)) return;
          const seq = Number(response.seq);
          if (response.ok === true && Number.isInteger(seq) && seq >= 0) lastAckedSeq = seq;
        },
        () => {
          if (!unacked.delete(id)) return;
          drops += 1;
          uncertain = true;
        }
      );
    } else if (reply !== undefined) {
      void reply.catch(() => {});
    }
    return { reply };
  }

  if (target.type === "unix") {
    void Bun.connect({ unix: target.path, socket: handlers }).catch((error: unknown) => {
      if (!readySettled) {
        readySettled = true;
        rejectReady?.(error instanceof Error ? error : new Error(String(error)));
      }
      rejectPending(error instanceof Error ? error : new Error(String(error)));
    });
  } else {
    void Bun.connect({ hostname: target.host, port: target.port, socket: handlers }).catch((error: unknown) => {
      if (!readySettled) {
        readySettled = true;
        rejectReady?.(error instanceof Error ? error : new Error(String(error)));
      }
      rejectPending(error instanceof Error ? error : new Error(String(error)));
    });
  }

  return {
    transport: "socket",
    endpoint,
    ready: () => readyPromise,
    ackedSeq: () => lastAckedSeq,
    appendAck: async (record: AuditRecord): Promise<AuditEntry> => {
      await readyPromise;
      const snapshot: AuditRecord = { ...record };
      const { reply } = enqueueAppend(snapshot);
      if (reply === undefined) throw new Error("AUDIT_QUEUE_FULL");
      const response = await reply;
      const seq = Number(response.seq);
      if (response.ok !== true || !Number.isInteger(seq) || seq < 0) throw new Error("AUDIT_INVALID_ACK");
      lastAckedSeq = seq;
      const entry: AuditEntry = {
        seq,
        record: snapshot,
        prevHash: typeof response.prevHash === "string" ? response.prevHash : "0",
        hash: typeof response.hash === "string" ? response.hash : hash(fingerprint(seq, "0", snapshot)),
      };
      entries.push(entry);
      return { ...entry, record: { ...snapshot } };
    },
    flush: async () => {
      await readyPromise;
      await request({ kind: "ping" });
    },
    get entries(): readonly AuditEntry[] {
      return snapshotAuditEntries(entries);
    },
    append(record: AuditRecord): AuditEntry {
      const entry = appendAuditEntry(entries, record, hash);
      enqueueAppend(entry.record);
      return entry;
    },
    noteDrop(): void {
      drops += 1;
    },
    finalized(revision: number): FinalizedState {
      if (!Number.isInteger(revision) || revision < 0) throw new Error("INVALID_REVISION");
      if (revision > entries.length) return "incomplete";
      if (
        uncertain ||
        unacked.size > 0 ||
        queue.some((request) => request.kind === "append")
      ) {
        return "incomplete";
      }
      return drops > 0 ? "complete-with-drops" : "complete";
    },
    async finalizeRemote(revision: number, finalized: FinalizedState): Promise<SocketFinalizeResult> {
      await readyPromise;
      await request({ kind: "ping" });
      const response = await request({ kind: "finalize", revision, finalized });
      return {
        ok: response.ok === true,
        revision: Number(response.revision),
        seq: Number(response.seq),
      };
    },
    async verifyRemote(revision: number): Promise<AuditIntegrityResult> {
      await readyPromise;
      await request({ kind: "ping" });
      const response = await request({ kind: "verify", revision });
      const result = response.result as AuditIntegrityResult;
      return {
        ok: result.ok,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
        entries: result.entries,
        ...(result.finalized === undefined ? {} : { finalized: result.finalized }),
      };
    },
    async close(): Promise<void> {
      if (closed) return;
      const active = writer;
      if (active !== undefined) {
        drain();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("AUDIT_CLOSE_TIMEOUT")), 1500);
        });
        await Promise.race([request({ kind: "ping" }), timeout]).catch(() => {});
        if (timer !== undefined) clearTimeout(timer);
        for (const id of unacked.keys()) {
          if (unacked.delete(id)) drops += 1;
        }
        closed = true;
        active.end();
      } else {
        drops += queue.filter((request) => request.kind === "append").length;
        queue.length = 0;
        closed = true;
      }
      writer = undefined;
      rejectPending(new Error("AUDIT_SINK_CLOSED"));
      uncertain = false;
    },
  };
}
