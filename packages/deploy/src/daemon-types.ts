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

/** 跨 daemon 代次共享的事件日志：handover 前后订阅者不丢失任何事件。 */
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
  /** 明文 token 只在装配处短暂出现；daemon 仅保存 SHA-256 摘要。 */
  readonly token?: string;
  /** 已经哈希过的 token，供 handover/restart 在不传递明文的情况下复用。 */
  readonly tokenHash?: string;
  /** 可注入的 token 校验器，用于直接断言常数时间比较路径。 */
  readonly tokenVerifier?: TokenVerifier;
  readonly config: DeployConfig;
  readonly runtime: RpcRuntime;
  readonly runtimeFactory?: () => RpcRuntime;
  readonly port?: number;
  readonly ipcPort?: number;
  readonly host?: string;
  /** 非 loopback 必填 TLS/mTLS；loopback 明文必须显式 allowPlainLoopback。 */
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
  /** 可注入时钟：租约 TTL 与续租判定都用这个时钟，便于假时钟测试。 */
  readonly now?: () => number;
  readonly leaseTtlMs?: number;
  /** 0 表示禁用自动续租（仅用于过期反例）；默认 TTL 的 1/3。 */
  readonly leaseRenewMs?: number;
  /** 过期后是否自动重新获取租约；关闭后保持 EXPIRED 终态，便于故障观察。 */
  readonly leaseAutoRecover?: boolean;
  /** 内部：handover 后继强制接管，不经过 tryAcquire 的双启动保护。 */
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
