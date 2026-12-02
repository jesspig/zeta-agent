import { Buffer } from "node:buffer";
import { RPC_ERROR_CODES, type RpcRequest, type RpcResponse } from "./rpc";
import type { TokenVerifier } from "./token";
import type { IpcClient, IpcSocket } from "./daemon-types";

export interface IpcGatewayOptions {
  readonly verifier: TokenVerifier;
  generation(): number;
  readonly owner: string;
  readonly maxClients: number;
  readonly maxAuthFailures: number;
  readonly maxBufferBytes: number;
  onRpc(request: RpcRequest): Promise<RpcResponse>;
}

export interface IpcGateway {
  readonly count: number;
  data(socket: IpcSocket, data: Uint8Array): void;
  close(socket: IpcSocket): void;
  send(socket: IpcSocket, frame: Record<string, unknown>): void;
  sendWhere(predicate: (client: IpcClient) => boolean, frame: Record<string, unknown>): void;
  sendAll(frame: Record<string, unknown>): void;
  sweep(now: number, idleMs: number): void;
  clear(): void;
}

/** IPC 帧解析、字节计数、鉴权失败与连接上限的状态都封闭在本模块。 */
export function createIpcGateway(options: IpcGatewayOptions): IpcGateway {
  const { verifier, generation, owner, maxClients, maxAuthFailures, maxBufferBytes } = options;
  const clients = new Map<IpcSocket, IpcClient>();

  function send(socket: IpcSocket, frame: Record<string, unknown>): void {
    try {
      socket.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // 对端可能已消失；心跳扫描负责清理。
    }
  }

  function drop(socket: IpcSocket, client: IpcClient): void {
    clients.delete(socket);
    try {
      socket.end();
    } catch {
      // 已断开。
    }
  }

  function unauthorized(socket: IpcSocket, client: IpcClient): void {
    client.authFailures += 1;
    send(socket, { kind: "error", error: "UNAUTHORIZED" });
    if (client.authFailures >= maxAuthFailures) drop(socket, client);
  }

  function handleFrame(socket: IpcSocket, client: IpcClient, raw: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (frame.kind === "hello") {
      if (!verifier.verify(frame.token)) {
        unauthorized(socket, client);
        return;
      }
      client.lastSeen = Date.now();
      send(socket, { kind: "hello.ack", generation: generation(), owner });
      return;
    }
    if (!verifier.verify(frame.token)) {
      unauthorized(socket, client);
      return;
    }
    if (frame.generation !== generation()) {
      send(socket, {
        kind: "error",
        error: "STALE_GENERATION",
        generation: generation(),
        received: frame.generation,
      });
      return;
    }
    client.lastSeen = Date.now();
    if (frame.kind === "heartbeat") {
      send(socket, { kind: "heartbeat.ack", generation: generation(), seq: frame.seq, at: client.lastSeen });
      return;
    }
    if (frame.kind === "rpc") {
      void options.onRpc(frame.request as RpcRequest).then((response) => {
        send(socket, { kind: "rpc.result", id: frame.id, response });
      });
      return;
    }
    send(socket, {
      kind: "error",
      error: "INVALID_REQUEST",
      code: RPC_ERROR_CODES.INVALID_REQUEST,
    });
  }

  return {
    get count() {
      return clients.size;
    },
    data(socket, data) {
      let client = clients.get(socket);
      if (client === undefined) {
        if (clients.size >= maxClients) {
          try {
            socket.end();
          } catch {
            // 已断开。
          }
          return;
        }
        client = {
          generation: generation(),
          lastSeen: Date.now(),
          buffer: "",
          bufferedBytes: 0,
          authFailures: 0,
          decoder: new TextDecoder(),
        };
        clients.set(socket, client);
      }
      client.bufferedBytes += data.byteLength;
      if (client.bufferedBytes > maxBufferBytes) {
        drop(socket, client);
        return;
      }
      client.buffer += client.decoder.decode(data, { stream: true });
      let index = client.buffer.indexOf("\n");
      while (index >= 0) {
        const line = client.buffer.slice(0, index);
        client.buffer = client.buffer.slice(index + 1);
        client.bufferedBytes -= Buffer.byteLength(line, "utf8") + 1;
        index = client.buffer.indexOf("\n");
        if (line.length === 0) continue;
        if (Buffer.byteLength(line, "utf8") > maxBufferBytes) {
          drop(socket, client);
          return;
        }
        handleFrame(socket, client, line);
      }
    },
    close(socket) {
      clients.delete(socket);
    },
    send,
    sendWhere(predicate, frame) {
      for (const [socket, client] of clients) {
        if (predicate(client)) send(socket, frame);
      }
    },
    sendAll(frame) {
      for (const socket of clients.keys()) send(socket, frame);
    },
    sweep(now, idleMs) {
      for (const [socket, client] of clients) {
        if (now - client.lastSeen > idleMs) drop(socket, client);
      }
    },
    clear() {
      for (const [socket, client] of clients) drop(socket, client);
      clients.clear();
    },
  };
}
