import {
  assertEnforcement,
  createCredentialBroker,
  createEgressPolicy,
  createOutboundClient,
  resolveOutboundFetch,
  type Capabilities,
  type Command,
  type CredentialBinding,
  type CredentialBoundaryRef,
  type DnsGate,
  type EgressGateway,
  type EgressPolicy,
  type EgressPolicyOptions,
  type ExecutionBackend,
  type LayerState,
  type OutboundClient,
  type RunOptions,
  type RunResult,
} from "@zeta-agent/components";
import {
  RPC_ERROR_CODES,
  type RpcRequest,
  type RpcResponse,
  type RpcSessionControl,
} from "./rpc";

export const GRPC_STATUS = Object.freeze({
  OK: 0,
  CANCELLED: 1,
  UNKNOWN: 2,
  INVALID_ARGUMENT: 3,
  NOT_FOUND: 5,
  PERMISSION_DENIED: 7,
  UNAVAILABLE: 14,
  INTERNAL: 13,
  UNAUTHENTICATED: 16,
});

export function toGrpcStatus(response: RpcResponse): number {
  if (response.error === undefined) return GRPC_STATUS.OK;
  switch (response.error.code) {
    case RPC_ERROR_CODES.INVALID_REQUEST:
    case RPC_ERROR_CODES.INVALID_PARAMS:
      return GRPC_STATUS.INVALID_ARGUMENT;
    case RPC_ERROR_CODES.METHOD_NOT_FOUND:
      return GRPC_STATUS.NOT_FOUND;
    case RPC_ERROR_CODES.NOT_LEADER:
    case RPC_ERROR_CODES.STALE_GENERATION:
      return GRPC_STATUS.PERMISSION_DENIED;
    case -32001:
      return GRPC_STATUS.UNAUTHENTICATED;
    default:
      return GRPC_STATUS.INTERNAL;
  }
}

export class RemoteRpcError extends Error {
  readonly code: number;
  readonly status: number;

  constructor(message: string, code: number, status: number) {
    super(message);
    this.name = "RemoteRpcError";
    this.code = code;
    this.status = status;
  }
}

export interface RemoteClientOptions {
  readonly url: string;
  readonly token: string;
  readonly generation?: number;
  readonly fetch?: typeof fetch;
  readonly outbound?: OutboundClient;
  readonly egress?: EgressPolicy | EgressPolicyOptions;
}

export interface RemoteInvokeResult {
  readonly response: RpcResponse;
  readonly status: number;
}

export interface RemoteClient {
  readonly url: string;
  readonly generation: number | undefined;
  call(method: string, params?: Record<string, unknown>): Promise<RpcResponse>;
  invoke(method: string, params?: Record<string, unknown>): Promise<RemoteInvokeResult>;
  prompt(text: string): Promise<RpcResponse>;
  steer(message: unknown): Promise<RpcResponse>;
  followUp(message: unknown): Promise<RpcResponse>;
  cancel(): Promise<RpcResponse>;
  approve(request: Record<string, unknown>): Promise<RpcResponse>;
  load(sessionId: string): Promise<RpcResponse>;
  fork(fromId?: string): Promise<RpcResponse>;
  resume(frameId: string): Promise<RpcResponse>;
  compact(sessionId: string): Promise<RpcResponse>;
  readiness(): Promise<RpcResponse>;
  liveness(): Promise<RpcResponse>;
  configDigest(): Promise<RpcResponse>;
  health(): Promise<RpcResponse>;
}

export function createRemoteClient(options: RemoteClientOptions): RemoteClient {
  if (typeof options.url !== "string" || options.url.length === 0) throw new Error("REMOTE_URL_REQUIRED");
  if (typeof options.token !== "string" || options.token.length === 0) throw new Error("REMOTE_TOKEN_REQUIRED");
  const url = options.url.replace(/\/+$/, "");
  const fetchImpl = resolveOutboundFetch({
    ...(options.outbound === undefined ? {} : { outbound: options.outbound }),
    ...(options.egress === undefined ? {} : { egress: options.egress }),
    fetch: options.fetch ?? globalThis.fetch,
  });
  let seq = 0;

  async function invoke(method: string, params?: Record<string, unknown>): Promise<RemoteInvokeResult> {
    const request: RpcRequest = {
      jsonrpc: "2.0",
      id: (seq += 1),
      method,
      ...(params === undefined ? {} : { params }),
    };
    const response = await fetchImpl(`${url}/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.token}`,
        "x-zeta-token": options.token,
        ...(options.generation === undefined ? {} : { "x-zeta-generation": String(options.generation) }),
      },
      body: JSON.stringify(request),
    });
    const payload = (await response.json()) as RpcResponse;
    return { response: payload, status: response.ok ? toGrpcStatus(payload) : GRPC_STATUS.UNAVAILABLE };
  }

  async function call(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const { response, status } = await invoke(method, params);
    if (response.error !== undefined || status !== GRPC_STATUS.OK) {
      throw new RemoteRpcError(
        response.error?.message ?? `REMOTE_HTTP_${status}`,
        response.error?.code ?? -1,
        status
      );
    }
    return response;
  }

  return {
    url,
    generation: options.generation,
    call,
    invoke,
    prompt: (text) => call("prompt", { text }),
    steer: (message) => call("steer", { message }),
    followUp: (message) => call("followUp", { message }),
    cancel: () => call("cancel"),
    approve: (request) => call("approve", request),
    load: (sessionId) => call("session.load", { sessionId }),
    fork: (fromId) => call("session.fork", fromId === undefined ? {} : { fromId }),
    resume: (frameId) => call("session.resume", { frameId }),
    compact: (sessionId) => call("session.compact", { sessionId }),
    readiness: () => call("readiness"),
    liveness: () => call("liveness"),
    configDigest: () => call("configDigest"),
    health: () => call("health"),
  };
}

export function createRemoteSessionControl(client: RemoteClient): RpcSessionControl {
  const resultOf = (response: RpcResponse): Record<string, unknown> => {
    if (typeof response.result !== "object" || response.result === null) {
      throw new Error("REMOTE_SESSION_RESULT_INVALID");
    }
    return response.result as Record<string, unknown>;
  };
  return {
    async load(sessionId) {
      const result = resultOf(await client.load(sessionId));
      return { sessionId: String(result.sessionId ?? sessionId), messages: Array.isArray(result.messages) ? result.messages : [] };
    },
    async fork(fromId) {
      const result = resultOf(await client.fork(fromId));
      return { sessionId: String(result.sessionId ?? ""), from: (result.from as string | null | undefined) ?? null };
    },
    async resume(frameId) {
      const result = resultOf(await client.resume(frameId));
      return { sessionId: String(result.sessionId ?? frameId), frameId: String(result.frameId ?? frameId) };
    },
    async compact(sessionId) {
      const result = resultOf(await client.compact(sessionId));
      return { sessionId: String(result.sessionId ?? sessionId), compacted: result.compacted === true };
    },
  };
}

export interface RemoteBackendOptions {
  readonly client: RemoteClient;
  readonly name?: string;
  readonly proof?: RemoteCapabilityProof;
}

export interface RemoteCapabilityProof {
  readonly source: "rpc:backend.capabilities";
  readonly capabilities: Capabilities;
  readonly at: number;
}

const REMOTE_CAPABILITIES: Capabilities = Object.freeze({
  isolation: "degraded",
  seccomp: "unsupported",
  fsConfinement: "degraded",
  auditSink: "degraded",
  egressDefaultDeny: "degraded",
});

const CAPABILITY_LAYERS = ["isolation", "seccomp", "fsConfinement", "auditSink", "egressDefaultDeny"] as const;
const VALID_LAYER_STATES: ReadonlySet<string> = new Set(["active", "degraded", "unsupported", "disabled"]);

export async function probeRemoteCapabilities(client: RemoteClient): Promise<RemoteCapabilityProof> {
  const reply = await client.call("backend.capabilities");
  const raw = reply.result;
  if (typeof raw !== "object" || raw === null) throw new Error("REMOTE_CAPABILITY_PROOF_INVALID");
  const candidate = raw as Record<string, unknown>;
  const capabilities = {} as Capabilities;
  for (const layer of CAPABILITY_LAYERS) {
    const state = candidate[layer];
    if (typeof state !== "string" || !VALID_LAYER_STATES.has(state)) {
      throw new Error("REMOTE_CAPABILITY_PROOF_INVALID");
    }
    capabilities[layer] = state as LayerState;
  }
  return { source: "rpc:backend.capabilities", capabilities, at: Date.now() };
}

function remoteCapabilities(proof: RemoteCapabilityProof | undefined): Capabilities {
  if (proof === undefined || proof.source !== "rpc:backend.capabilities") {
    return { ...REMOTE_CAPABILITIES };
  }
  const merged = { ...REMOTE_CAPABILITIES } as Capabilities;
  for (const layer of CAPABILITY_LAYERS) {
    const state = proof.capabilities[layer];
    if (typeof state === "string" && VALID_LAYER_STATES.has(state)) merged[layer] = state as LayerState;
  }
  return merged;
}

export function createRemoteBackend(options: RemoteBackendOptions): ExecutionBackend {
  const capabilities = remoteCapabilities(options.proof);
  return {
    name: options.name ?? "remote",
    capabilities: () => ({ ...capabilities }),
    async run(command: Command, runOptions: RunOptions = {}): Promise<RunResult> {
      assertEnforcement(capabilities);
      const reply = await options.client.call("backend.run", {
        argv: [...command.argv],
        ...(runOptions.realm === undefined ? {} : { realm: runOptions.realm }),
      });
      const result = reply.result as Partial<RunResult> | undefined;
      if (typeof result !== "object" || result === null) throw new Error("REMOTE_BACKEND_INVALID_RESULT");
      return {
        exitCode: Number(result.exitCode ?? 1),
        stdout: typeof result.stdout === "string" ? result.stdout : "",
        stderr: typeof result.stderr === "string" ? result.stderr : "",
        isolated: typeof result.isolated === "string" ? result.isolated : null,
      };
    },
    dispose: () => {},
  };
}

export interface RemoteSidecarOptions {
  readonly url: string;
  readonly token: string;
  readonly secret: { readonly name: string; readonly secret: string; readonly binding: CredentialBinding };
  readonly egress: EgressPolicyOptions;
  readonly generation?: number;
  readonly fetch?: typeof fetch;
  readonly dns?: DnsGate;
}

export interface RemoteSidecar {
  readonly credential: CredentialBoundaryRef;
  readonly gateway: EgressGateway;
  readonly client: RemoteClient;
  close(): void;
}

export function createRemoteSidecar(options: RemoteSidecarOptions): RemoteSidecar {
  const broker = createCredentialBroker();
  const handle = broker.issue({
    name: options.secret.name,
    binding: options.secret.binding,
    secret: options.secret.secret,
  });
  const credential: CredentialBoundaryRef = { broker, handle };
  const outbound = createOutboundClient({
    egress: createEgressPolicy(options.egress),
    fetch: options.fetch ?? globalThis.fetch,
    ...(options.dns === undefined ? {} : { dns: options.dns }),
    credential,
  });
  const gateway = outbound.gateway;
  const client = createRemoteClient({
    url: options.url,
    token: options.token,
    ...(options.generation === undefined ? {} : { generation: options.generation }),
    outbound,
  });
  return {
    credential,
    gateway,
    client,
    close() {
      broker.invalidateAll();
    },
  };
}
