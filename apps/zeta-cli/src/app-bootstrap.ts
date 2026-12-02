import { join } from "node:path";
import {
  createDefaultRuntime,
  createOpenAiStreamFn,
  type Agent,
  type AgentStreamFn,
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


/**
 * 连接后选择有效模型：保留仍存在于新列表的用户选择；
 * 未连接（echo）或旧模型不在新列表时采用首个模型；无可用模型返回 undefined。
 */
export function selectModelAfterConnect(
  currentModel: string,
  discoveredIds: readonly string[]
): string | undefined {
  const first = discoveredIds[0];
  if (currentModel !== "echo" && discoveredIds.includes(currentModel)) return currentModel;
  return first;
}

/** 连接代次序列：只有最新发起的连接结果才允许发布。 */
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
    // 生产 provider 必须给出显式终态；无 terminal 的 EOF 会被 broker 归一化为 incomplete_stream。
    yield { type: "done", stopReason: "stop" };
  };
}

/** 把 models.dev 的 "$input/output"（每百万 token）定价串解析为遥测计价。 */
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
  /** 已配置时才有模型；未配置 API/Key 时为空（不显示任何模型）。 */
  readonly models: readonly string[];
  readonly connection: Connection | undefined;
  readonly missing: readonly string[];
  readonly initialModel: string | undefined;
  setModel(model: string): void;
  /** 设置内存连接配置（不落盘）。 */
  connect(baseUrl: string, apiKey: string): void;
}

/** 统一 loader：config → 默认装配（含 root fiber）→ 返回共享运行时句柄。 */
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
  // daemon/rpc 是跨进程控制面：会话与 workspace 必须落在真实持久存储，不用内存 stub。
  const persistentControl = args.mode === "daemon" || args.mode === "rpc" ||
    typeof process.env.ZETA_SESSION_PATH === "string";
  const sessionStorePath = process.env.ZETA_SESSION_PATH ??
    (persistentControl ? join(resolveDataDir(), "session.jsonl") : undefined);
  const workspaceStorePath = process.env.ZETA_WORKSPACE_PATH ??
    (persistentControl ? join(resolveDataDir(), "workspace") : undefined);
  const runtime = await createDefaultRuntime({
    streamFn,
    allowedDirectories: [process.cwd()],
    profile: args.profile,
    embeddedResources: embeddedResources(),
    hotReloadDirs: args.watchDirs,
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
    // 未配置 API/Key 时不显示任何模型。
    models: [],
    get connection() {
      return connection;
    },
    missing: resolution.kind === "fallback" ? resolution.missing : [],
    initialModel: resolution.kind === "configured" ? modelName : undefined,
    setModel(next: string) {
      modelName = next;
    },
    connect(baseUrl: string, apiKey: string) {
      connection = { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey };
      outbound = createConnectionOutbound(connection.baseUrl);
      // 不在此处清空模型；模型选择由 selectModelAfterConnect 基于新列表统一决定。
    },
  };
}
