import type { RolloutController } from "@zeta-agent/framework";
import type { ControlFence, ControlLease } from "./control-lease";
import type { DeployConfig } from "./deployment";
import type { RpcRequest, RpcResponse, RpcRuntime } from "./rpc";
import type { StdoutWriter } from "./stdout";
import type { TokenVerifier } from "./token";
import type { DaemonTlsConfig } from "./transport";

export interface DaemonEvent {
  readonly type: string;
  readonly seq: number;
  readonly generation: number;
  readonly at: number;
  readonly [key: string]: unknown;
}

export interface EventHub {
  readonly events: readonly DaemonEvent[];
  emit(event: { readonly type: string; readonly [key: string]: unknown }): DaemonEvent;
  subscribe(listener: (event: DaemonEvent) => void): () => void;
}

export function createEventHub(): EventHub {
  const events: DaemonEvent[] = [];
  const listeners = new Set<(event: DaemonEvent) => void>();
  let seq = 0;
  return {
    get events() {
      return [...events];
    },
    emit(input) {
      const event: DaemonEvent = {
        ...input,
        type: input.type,
        seq: (seq += 1),
        generation: typeof input.generation === "number" ? input.generation : 0,
        at: Date.now(),
      };
      events.push(event);
      for (const listener of [...listeners]) listener(event);
      return event;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface DaemonOptions {
  readonly token?: string;
  readonly tokenHash?: string;
  readonly tokenVerifier?: TokenVerifier;
  readonly config: DeployConfig;
  readonly runtime: RpcRuntime;
  readonly runtimeFactory?: () => RpcRuntime;
  readonly port?: number;
  readonly ipcPort?: number;
  readonly host?: string;
  readonly tls?: DaemonTlsConfig;
  readonly allowPlainLoopback?: boolean;
  readonly heartbeatMs?: number;
  readonly autoRestart?: boolean;
  readonly owner?: string;
  readonly fence?: ControlFence;
  readonly hub?: EventHub;
  readonly rollout?: RolloutController;
  readonly writer?: StdoutWriter;
  readonly echoResponses?: boolean;
  readonly maxRpcBodyBytes?: number;
  readonly maxIpcClients?: number;
  readonly maxAuthFailures?: number;
  readonly maxIpcBufferBytes?: number;
  readonly now?: () => number;
  readonly leaseTtlMs?: number;
  readonly leaseRenewMs?: number;
  readonly leaseAutoRecover?: boolean;
  readonly force?: boolean;
}

export interface DaemonHandle {
  readonly port: number;
  readonly ipcPort: number;
  readonly url: string;
  readonly owner: string;
  readonly generation: number;
  readonly clients: number;
  readonly fence: ControlFence;
  readonly lease: ControlLease | undefined;
  readonly restartCount: number;
  readonly handoverCount: number;
  readiness(): boolean;
  liveness(): boolean;
  configDigest(): string;
  health(): Record<string, unknown>;
  rpc(request: RpcRequest): Promise<RpcResponse>;
  emit(event: { readonly type: string; readonly [key: string]: unknown }): DaemonEvent;
  fault(): void;
  restart(): Promise<void>;
  replace(next?: Partial<DaemonOptions>): Promise<DaemonHandle>;
  stop(): Promise<void>;
}

export interface IpcSocket {
  write(data: string): number;
  end(): void;
}

export interface IpcClient {
  readonly generation: number;
  lastSeen: number;
  buffer: string;
  bufferedBytes: number;
  authFailures: number;
  readonly decoder: TextDecoder;
}
