import { createRollout, type RolloutController } from "@zeta-agent/framework";
import { createControlFence } from "./control-lease";
import { computeDaemonConfigDigest } from "./config-digest";
import { bearerToken, json, readBoundedText } from "./daemon-http";
import { createIpcGateway } from "./daemon-ipc";
import { createDaemonLifecycle } from "./daemon-lifecycle";
import { createEventHub, type IpcSocket } from "./daemon-types";
import { start, type DeployHandle } from "./deployment";
import {
  createRpcDispatcher,
  encodeRpcResponse,
  RPC_ERROR_CODES,
  RPC_METHODS,
  type RpcDispatcher,
  type RpcRequest,
  type RpcResponse,
} from "./rpc";
import { createTokenVerifier, createTokenVerifierFromHash } from "./token";
import { assertTransportAllowed, resolveBunTls, transportScheme } from "./transport";
import type { DaemonHandle, DaemonOptions } from "./daemon-types";

export type { DaemonEvent, EventHub, DaemonOptions, DaemonHandle } from "./daemon-types";
export { createEventHub } from "./daemon-types";

const FORBIDDEN_RPC_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_MAX_RPC_BODY_BYTES = 64 * 1024;
const DEFAULT_MAX_IPC_CLIENTS = 64;
const DEFAULT_MAX_AUTH_FAILURES = 3;
const DEFAULT_MAX_IPC_BUFFER_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasForbiddenKey(value: unknown): boolean {
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_RPC_KEYS.has(key)) return true;
  }
  return false;
}

function isMethodAllowed(request: unknown, methods: RpcRuntimeMethodMap | undefined): request is RpcRequest {
  if (!isRecord(request) || typeof request.method !== "string" || hasForbiddenKey(request)) return false;
  if (hasForbiddenKey(request.params)) return false;
  const method = request.method;
  if ((RPC_METHODS as readonly string[]).includes(method)) return true;
  return (
    methods !== undefined &&
    Object.prototype.hasOwnProperty.call(methods, method) &&
    typeof methods[method] === "function"
  );
}

type RpcRuntimeMethodMap = NonNullable<DaemonOptions["runtime"]["methods"]>;

function methodNotFound(id: number): RpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code: RPC_ERROR_CODES.METHOD_NOT_FOUND, message: "METHOD_NOT_FOUND" },
  };
}

export function startDaemon(options: DaemonOptions): DaemonHandle {
  if (
    options.tokenVerifier === undefined &&
    typeof options.token !== "string" &&
    typeof options.tokenHash !== "string"
  ) {
    throw new Error("DAEMON_TOKEN_REQUIRED");
  }
  const verifier =
    options.tokenVerifier ??
    (options.tokenHash !== undefined ? createTokenVerifierFromHash(options.tokenHash) : createTokenVerifier(options.token!));

  const host = options.host ?? "127.0.0.1";
  const heartbeatMs = options.heartbeatMs ?? 1000;
  const owner = options.owner ?? "daemon";
  const now = options.now ?? (() => Date.now());
  const leaseTtlMs = options.leaseTtlMs ?? 30_000;
  const leaseRenewMs = options.leaseRenewMs ?? Math.max(1, Math.floor(leaseTtlMs / 3));
  const maxRpcBodyBytes = options.maxRpcBodyBytes ?? DEFAULT_MAX_RPC_BODY_BYTES;
  const maxIpcClients = options.maxIpcClients ?? DEFAULT_MAX_IPC_CLIENTS;
  const maxAuthFailures = options.maxAuthFailures ?? DEFAULT_MAX_AUTH_FAILURES;
  const maxIpcBufferBytes = options.maxIpcBufferBytes ?? DEFAULT_MAX_IPC_BUFFER_BYTES;

  assertTransportAllowed({ host, tls: options.tls, allowPlainLoopback: options.allowPlainLoopback });
  const bunTls = resolveBunTls(options.tls);

  const fence = options.fence ?? createControlFence({ now, ttlMs: leaseTtlMs });
  const hub = options.hub ?? createEventHub();
  const deploy: DeployHandle = start("daemon", options.config);
  deploy.setReadiness(true);

  let runtime = options.runtime;
  let dispatcher: RpcDispatcher = createRpcDispatcher(runtime);
  let rollout: RolloutController =
    options.rollout ?? createRollout({ hosts: [owner], initialGeneration: fence.generation });

  const ipc = createIpcGateway({
    verifier,
    generation: () => lifecycle.generation,
    owner,
    maxClients: maxIpcClients,
    maxAuthFailures,
    maxBufferBytes: maxIpcBufferBytes,
    onRpc: (request) => handleRpc(request),
  });

  const lifecycle = createDaemonLifecycle({
    fence,
    hub,
    owner,
    now,
    heartbeatMs,
    leaseTtlMs,
    leaseRenewMs,
    leaseAutoRecover: options.leaseAutoRecover !== false,
    autoRestart: options.autoRestart === true,
    force: options.force === true,
    onLeaseRecovered(generation) {
      ipc.sendWhere((client) => client.generation !== generation, { kind: "restart", generation });
    },
    onHeartbeat(stamped) {
      ipc.sweep(stamped, heartbeatMs * 4);
    },
    async onBeforeRestart() {
      if (options.runtimeFactory === undefined) throw new Error("RUNTIME_FACTORY_REQUIRED");
      runtime = options.runtimeFactory();
      dispatcher = createRpcDispatcher(runtime);
    },
    async onAfterRestart(generation) {
      await rollout.beginCanary([owner], generation);
      await rollout.promote();
      ipc.sendWhere((client) => client.generation !== generation, { kind: "restart", generation });
    },
  });

  function authorized(headerValue: string | null, tokenHeader: string | null): boolean {
    const byBearer = verifier.verify(bearerToken(headerValue));
    const byHeader = verifier.verify(tokenHeader);
    return byBearer || byHeader;
  }

  function liveness(): boolean {
    return !lifecycle.closed && !lifecycle.faulted && deploy.liveness() && runtime.probes.liveness();
  }

  function readiness(): boolean {
    return liveness() && deploy.readiness() && runtime.probes.readiness() && lifecycle.leaseActive;
  }

  function configDigest(): string {
    return computeDaemonConfigDigest(options.config, runtime.probes.configDigest());
  }

  async function handleRpc(request: RpcRequest): Promise<RpcResponse> {
    const id = isRecord(request) && typeof request.id === "number" ? request.id : 0;
    if (!isMethodAllowed(request, runtime.methods)) return methodNotFound(id);
    if (lifecycle.draining || !lifecycle.leaseActive) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: RPC_ERROR_CODES.NOT_LEADER, message: lifecycle.draining ? "DRAINING" : "NOT_LEADER" },
      };
    }
    lifecycle.beginRpc();
    const work = rollout.acquireWork(owner);
    try {
      const dispatched = await dispatcher.handle(request);
      // health RPC 与 /health 使用同一披露策略：digest 只能经显式 configDigest/digest 获取。
      const response =
        request.method === "health" && isRecord(dispatched.result)
          ? { ...dispatched, result: Object.fromEntries(Object.entries(dispatched.result).filter(([key]) => key !== "digest")) }
          : dispatched;
      if (options.echoResponses === true && options.writer !== undefined) {
        options.writer.write(`${encodeRpcResponse(response)}\n`);
      }
      return response;
    } finally {
      work.release();
      lifecycle.endRpc();
    }
  }

  const serveOptions = {
    hostname: host,
    port: options.port ?? 0,
    ...(bunTls !== undefined ? { tls: bunTls } : {}),
    async fetch(request: Request) {
      const url = new URL(request.url);
      if (request.method === "GET") {
        if (url.pathname === "/health") {
          const ready = readiness();
          return json({ ready, live: liveness() }, ready ? 200 : 503);
        }
        if (url.pathname === "/ready") {
          const ready = readiness();
          return json({ ready }, ready ? 200 : 503);
        }
        if (url.pathname === "/live") {
          const live = liveness();
          return json({ live }, live ? 200 : 503);
        }
        if (url.pathname === "/digest") {
          if (!authorized(request.headers.get("authorization"), request.headers.get("x-zeta-token"))) {
            return json({ error: "UNAUTHORIZED" }, 401);
          }
          return json({ digest: configDigest() });
        }
        return new Response("NOT_FOUND", { status: 404 });
      }
      if (url.pathname !== "/rpc" || request.method !== "POST") {
        return new Response("NOT_FOUND", { status: 404 });
      }
      if (!authorized(request.headers.get("authorization"), request.headers.get("x-zeta-token"))) {
        return json({ error: "UNAUTHORIZED" }, 401);
      }
      const generationHeader = request.headers.get("x-zeta-generation");
      if (generationHeader !== null && Number(generationHeader) !== lifecycle.generation) {
        return json(
          {
            jsonrpc: "2.0",
            id: 0,
            error: { code: RPC_ERROR_CODES.STALE_GENERATION, message: "STALE_GENERATION" },
          },
          409
        );
      }
      const body = await readBoundedText(request, maxRpcBodyBytes);
      if (body === undefined) return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
      let payload: RpcRequest;
      try {
        payload = JSON.parse(body) as RpcRequest;
      } catch {
        return json({ jsonrpc: "2.0", id: 0, error: { code: RPC_ERROR_CODES.INVALID_REQUEST, message: "INVALID_JSON" } });
      }
      if (!isMethodAllowed(payload, runtime.methods)) return json(methodNotFound(0));
      return json(await handleRpc(payload));
    },
  } as unknown as Parameters<typeof Bun.serve>[0];
  const httpServer = Bun.serve(serveOptions);

  const ipcServer = Bun.listen({
    hostname: host,
    port: options.ipcPort ?? 0,
    ...(bunTls !== undefined ? { tls: bunTls } : {}),
    socket: {
      data(socket: IpcSocket, data: Uint8Array) {
        ipc.data(socket, data);
      },
      close(socket: IpcSocket) {
        ipc.close(socket);
      },
      error(socket: IpcSocket) {
        ipc.close(socket);
      },
    },
  } as unknown as Parameters<typeof Bun.listen>[0]);

  async function replace(next: Partial<DaemonOptions> = {}): Promise<DaemonHandle> {
    if (lifecycle.closed) throw new Error("DAEMON_CLOSED");
    await lifecycle.drain();
    await rollout.beginCanary([owner], fence.generation + 1);
    await rollout.rollback();
    await rollout.drain(owner);
    const successor = startDaemon({
      token: next.token,
      tokenHash: next.token === undefined ? verifier.hash : undefined,
      tokenVerifier: next.tokenVerifier,
      config: next.config ?? options.config,
      runtime: next.runtime ?? options.runtimeFactory?.() ?? runtime,
      runtimeFactory: next.runtimeFactory ?? options.runtimeFactory,
      port: next.port ?? 0,
      ipcPort: next.ipcPort ?? 0,
      host: next.host ?? host,
      tls: next.tls ?? options.tls,
      allowPlainLoopback: next.allowPlainLoopback ?? options.allowPlainLoopback,
      heartbeatMs: next.heartbeatMs ?? heartbeatMs,
      autoRestart: next.autoRestart ?? options.autoRestart,
      now: next.now ?? now,
      leaseTtlMs: next.leaseTtlMs ?? leaseTtlMs,
      leaseRenewMs: next.leaseRenewMs ?? leaseRenewMs,
      leaseAutoRecover: next.leaseAutoRecover ?? options.leaseAutoRecover,
      owner: next.owner ?? `${owner}-successor`,
      fence,
      hub,
      writer: next.writer ?? options.writer,
      echoResponses: next.echoResponses ?? options.echoResponses,
      force: true,
      maxRpcBodyBytes: next.maxRpcBodyBytes ?? maxRpcBodyBytes,
      maxIpcClients: next.maxIpcClients ?? maxIpcClients,
      maxAuthFailures: next.maxAuthFailures ?? maxAuthFailures,
      maxIpcBufferBytes: next.maxIpcBufferBytes ?? maxIpcBufferBytes,
    });
    lifecycle.markHandover();
    ipc.sendAll({ kind: "handover", url: successor.url, generation: successor.generation });
    await stop();
    return successor;
  }

  async function stop(): Promise<void> {
    if (lifecycle.closed) return;
    lifecycle.stop();
    httpServer.stop(true);
    ipcServer.stop(true);
    ipc.clear();
    deploy.stop();
    await rollout.close();
  }

  const handle: DaemonHandle = {
    get port() {
      return httpServer.port ?? 0;
    },
    get ipcPort() {
      return (ipcServer as unknown as { port?: number }).port ?? 0;
    },
    get url() {
      return `${transportScheme(options.tls)}://${host}:${httpServer.port ?? 0}`;
    },
    owner,
    get generation() {
      return lifecycle.generation;
    },
    get clients() {
      return ipc.count;
    },
    fence,
    get lease() {
      return lifecycle.lease;
    },
    get restartCount() {
      return lifecycle.restartCount;
    },
    get handoverCount() {
      return lifecycle.handoverCount;
    },
    readiness,
    liveness,
    configDigest,
    health() {
      return {
        ready: readiness(),
        live: liveness(),
        generation: lifecycle.generation,
        clients: ipc.count,
        owner,
        restarts: lifecycle.restartCount,
        handovers: lifecycle.handoverCount,
        lease: lifecycle.leaseActive,
        leasePhase: lifecycle.leasePhase,
        renewals: lifecycle.renewals,
        failures: lifecycle.failures,
        inFlight: lifecycle.inFlight,
        draining: lifecycle.draining,
        scheme: transportScheme(options.tls),
      };
    },
    rpc: (request) => handleRpc(request),
    emit(input) {
      return hub.emit({ ...input, generation: lifecycle.generation });
    },
    fault() {
      lifecycle.fault();
    },
    restart: () => lifecycle.restart(),
    replace,
    stop,
  };

  hub.subscribe((event) => {
    ipc.sendWhere(
      (client) => client.generation === event.generation || event.generation === 0,
      { kind: "event", event }
    );
  });

  return handle;
}
