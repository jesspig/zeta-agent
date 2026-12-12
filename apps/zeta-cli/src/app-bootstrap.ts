import { join } from "node:path";
import {
  createDefaultRuntime,
  createOpenAiStreamFn,
  type Agent,
  type AgentStreamFn,
  type CompactionEvent,
  type DefaultRuntime,
} from "@zeta-agent/agent";
import { hostTarget, type DeployHandle } from "@zeta-agent/deploy";
import type { UsagePricing } from "@zeta-agent/tui";
import type { CliArgs } from "./args";
import { createConnectionOutbound } from "./connection";
import { resolveModelConfig } from "./config";
import { embeddedResources } from "./embedded-resources";
import { createProbeHandle } from "./probes";
import { resolveDataDir } from "./runtime";


export function selectModelAfterConnect(
  currentModel: string,
  discoveredIds: readonly string[]
): string | undefined {
  const first = discoveredIds[0];
  if (currentModel !== "echo" && discoveredIds.includes(currentModel)) return currentModel;
  return first;
}

export function createConnectionSequence(): {
  next(): number;
  isCurrent(generation: number): boolean;
} {
  let current = 0;
  return {
    next() {
      current += 1;
      return current;
    },
    isCurrent(generation) {
      return generation === current;
    },
  };
}

function echoStream(): AgentStreamFn {
  return async function* (request) {
    const last = request.messages.at(-1);
    if (last?.role === "user") yield `[echo] ${String(last.content)}`;
    yield { type: "done", stopReason: "stop" };
  };
}

export function parseModelPrice(price: string | undefined): UsagePricing | undefined {
  if (price === "free") return { inputPerMillion: 0, outputPerMillion: 0 };
  if (price === undefined || price === "-") return undefined;
  const match = /^\$([\d.]+)\/([\d.]+)$/.exec(price);
  const input = match?.[1];
  const output = match?.[2];
  if (input === undefined || output === undefined) return undefined;
  return { inputPerMillion: Number(input), outputPerMillion: Number(output) };
}

interface Connection {
  readonly baseUrl: string;
  readonly apiKey: string;
}

export interface AgentBundle {
  readonly runtime: DefaultRuntime;
  readonly sessionStore: DefaultRuntime["sessionStore"];
  readonly workspaceStore: DefaultRuntime["workspaceStore"];
  readonly approval: DefaultRuntime["approval"];
  readonly agent: Agent;
  readonly probes: DeployHandle;
  readonly model: string;
  readonly models: readonly string[];
  readonly connection: Connection | undefined;
  readonly missing: readonly string[];
  readonly initialModel: string | undefined;
  /** 压缩进度事件；宿主转发给界面。 */
  readonly compactionEvents: { subscribe(listener: (event: CompactionEvent) => void): () => void };
  setModel(model: string): void;
  connect(baseUrl: string, apiKey: string): void;
}

export async function makeRuntime(args: CliArgs): Promise<AgentBundle> {
  const resolution = resolveModelConfig(process.env);
  let connection: Connection | undefined =
    resolution.kind === "configured"
      ? { baseUrl: resolution.config.baseUrl, apiKey: resolution.config.apiKey }
      : undefined;
  let modelName = resolution.kind === "configured" ? resolution.config.model : "echo";
  let outbound = connection === undefined ? undefined : createConnectionOutbound(connection.baseUrl);
  const streamFn: AgentStreamFn = (request) => {
    if (connection !== undefined && outbound !== undefined) {
      return createOpenAiStreamFn({ ...connection, model: modelName }, outbound.fetch)(request);
    }
    return echoStream()(request);
  };
  const persistentControl = args.mode === "daemon" || args.mode === "rpc" ||
    typeof process.env.ZETA_SESSION_PATH === "string";
  const sessionStorePath = process.env.ZETA_SESSION_PATH ??
    (persistentControl ? join(resolveDataDir(), "session.jsonl") : undefined);
  const workspaceStorePath = process.env.ZETA_WORKSPACE_PATH ??
    (persistentControl ? join(resolveDataDir(), "workspace") : undefined);
  const compactionListeners = new Set<(event: CompactionEvent) => void>();
  const runtime = await createDefaultRuntime({
    streamFn,
    allowedDirectories: [process.cwd()],
    profile: args.profile,
    embeddedResources: embeddedResources(),
    hotReloadDirs: args.watchDirs,
    compactionEmit: (event) => {
      for (const listener of [...compactionListeners]) listener(event);
    },
    ...(sessionStorePath === undefined ? {} : { sessionStorePath }),
    ...(workspaceStorePath === undefined ? {} : { workspaceStorePath }),
    ...(sessionStorePath === undefined ? {} : {
      compactionBudget: { totalContextLimit: 128_000, compactionThreshold: 96_000 },
      compactionMaxOutputBytes: 64 * 1024,
    }),
  });
  const probes = createProbeHandle(runtime, { target: hostTarget() ?? "linux-x64", profile: args.profile });
  return {
    runtime,
    approval: runtime.approval,
    sessionStore: runtime.sessionStore,
    workspaceStore: runtime.workspaceStore,
    agent: runtime.agent,
    probes,
    get model() {
      return modelName;
    },
    models: [],
    get connection() {
      return connection;
    },
    missing: resolution.kind === "fallback" ? resolution.missing : [],
    initialModel: resolution.kind === "configured" ? modelName : undefined,
    compactionEvents: {
      subscribe(listener) {
        compactionListeners.add(listener);
        return () => {
          compactionListeners.delete(listener);
        };
      },
    },
    setModel(next: string) {
      modelName = next;
    },
    connect(baseUrl: string, apiKey: string) {
      connection = { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey };
      outbound = createConnectionOutbound(connection.baseUrl);
    },
  };
}
