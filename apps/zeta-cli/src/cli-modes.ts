import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createCommandRegistry,
  decorateModels,
  fetchModelIds,
  MODES,
  parseCommand,
  selectMode,
  type ModeName,
  type ModePlugin,
} from "@zeta-agent/agent";
import { createRpcDispatcher, createStdoutWriter, decodeRpcRequest, encodeRpcResponse, type RpcDispatcher } from "@zeta-agent/deploy";
import type { RuntimeMessage, RuntimeTuiHandle, SubmitMode } from "@zeta-agent/tui";
import type { CliArgs } from "./args";
import { createConnectionOutbound } from "./connection";
import { createConnectionSequence, parseModelPrice, selectModelAfterConnect, type AgentBundle } from "./app-bootstrap";
import { createCliRpcRuntime } from "./daemon";
import { createDeferredTelemetry, withFirstFrame } from "./deferred-telemetry";
import { handleProbeFrame } from "./probes";
import { resolveDataDir } from "./runtime";
import { runCompactCommand } from "./session-commands";
import { createSteerRunner } from "./steer";
import { buildTuiOptions } from "./tui-options";

function toRuntimeMessages(messages: readonly { role: string; content: unknown }[]): readonly RuntimeMessage[] {
  return messages.map((message) => ({ role: message.role, content: message.content }));
}

export async function loadInteractiveTui() {
  await import("@opentui/solid/preload");
  return import("@zeta-agent/tui");
}

export interface CliModeSelection {
  readonly name: ModeName;
  readonly plugin: ModePlugin;
}

/**
 * 单一 ModePlugin loader：CLI 形态只在这里映射到 agent 的四种模式插件。
 * 交互式插件 requiresTTY；守卫在 loadInteractiveTui() 之前完成，
 * 因此 headless/print/json/rpc 永远走不到 OpenTUI import。
 */
export function loadModePlugin(
  args: CliArgs,
  tty: boolean = process.stdin.isTTY === true,
): CliModeSelection | undefined {
  if (args.mode === "daemon" || args.mode === "remote") return undefined;
  const name: ModeName =
    args.mode === "tui" ? "interactive"
      : args.mode === "headless" ? "print"
        : args.mode === "json" ? "json"
          : "rpc";
  const plugin = selectMode(name);
  if (plugin.requiresTTY && !tty) return undefined;
  return { name, plugin };
}


export async function runTui(args: CliArgs, bundle: AgentBundle, version: string): Promise<number> {
  // TTY 守卫必须先于任何 TUI/OpenTUI import：非 TTY 时绝不加载原生渲染栈。
  if (process.stdin.isTTY !== true) {
    process.stdout.write("(非 TTY：请用 zeta --headless \"提示词\"；交互式 TUI 需要 TTY)\n");
    return 0;
  }
  const { detectGitBranch, renderTui } = await loadInteractiveTui();
  const agent = bundle.agent;

  const registry = createCommandRegistry();
  let tui: RuntimeTuiHandle | undefined;

  const notice = (text: string): void => {
    tui?.appendMessage({ role: "notice", content: text });
  };

  registry.register({
    name: "connect",
    description: "设置 API Base URL 与 Key（仅内存）",
    category: "session",
    handler: () => {
      // 实际交互由 TUI 的 /connect 本地命令打开连接对话框处理。
      notice("请用 /connect 打开连接对话框，输入 Base URL 与 API Key");
    },
  });
  registry.register({
    name: "session",
    description: "查看会话信息",
    category: "session",
    handler: () => {
      notice(`session: ${agent.state.messages.length} messages · model ${bundle.model}`);
    },
  });
  registry.register({
    name: "compact",
    description: "压缩会话上下文",
    category: "session",
    handler: async () => {
      await runCompactCommand(bundle.runtime.protocol, notice);
    },
  });
  registry.register({
    name: "export",
    description: "导出会话为 JSONL",
    category: "export",
    handler: () => {
      const dir = join(resolveDataDir(), "exports");
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `session-${Date.now()}.jsonl`);
      writeFileSync(path, agent.state.messages.map((message) => JSON.stringify(message)).join("\n"), "utf8");
      notice(`export: ${path}`);
    },
  });

  const hostCommands = new Set(["session", "compact", "export"]);
  const connectionSeq = createConnectionSequence();

  /** 设置内存连接并拉取 /v1/models；仅最新代次可发布，失败也不覆盖更新的连接。 */
  const applyConnection = async (baseUrl: string, apiKey: string): Promise<void> => {
    const generation = connectionSeq.next();
    notice(`连接 ${baseUrl}：正在拉取模型列表…`);
    try {
      const ids = await fetchModelIds({
        baseUrl,
        apiKey,
        outbound: createConnectionOutbound(baseUrl),
      });
      if (!connectionSeq.isCurrent(generation)) return; // 迟到结果，忽略
      const previousModel = bundle.model;
      const chosen = selectModelAfterConnect(previousModel, ids);
      if (chosen === undefined) {
        throw new Error("MODELS_EMPTY: 无可发送的模型");
      }
      bundle.connect(baseUrl, apiKey);
      bundle.setModel(chosen);
      const options = decorateModels(ids);
      tui?.setModelOptions(options);
      tui?.setModel(chosen);
      notice(`已连接：${ids.length} 个模型（当前 ${chosen}，/model 可切换）`);
    } catch (error) {
      if (!connectionSeq.isCurrent(generation)) return; // 过期的失败也不提示
      notice(`连接失败：${(error as Error).message}；请用 /connect 重新设置 API 与 Key`);
    }
  };

  // 若启动时已配置环境变量，尝试拉取真实模型列表。
  if (bundle.connection !== undefined) {
    void applyConnection(bundle.connection.baseUrl, bundle.connection.apiKey);
  }

  const startSteer = createSteerRunner({
    isBusy: () => agent.state.isStreaming || agent.state.pendingToolCalls.size > 0,
    prompt: async (text) => {
      const result = await agent.prompt(text);
      if (!result.ok && result.error !== undefined) notice(`运行失败 ${result.error.code}: ${result.error.message}`);
      return result;
    },
    waitForIdle: () => agent.waitForIdle(),
    onBusy: () => notice("正在运行中：请等待完成，或按 Esc 中止后再发送"),
    onError: (error) => notice(`发送失败：${(error as Error).message}`),
    restoreDraft: (text) => tui?.restoreDraft?.(text),
  }).start;

  const handleCommand = async (text: string, mode: SubmitMode = "steer"): Promise<boolean> => {
    if (!text.startsWith("/")) {
      if (mode === "follow-up") {
        agent.followUp({ role: "user", content: text });
        notice(`已排队 follow-up：${text}`);
        return true;
      }
      return startSteer(text).accepted;
    }
    const result = await registry.execute(text);
    if (!result.ok) {
      const parsed = parseCommand(text);
      notice(`未知命令：/${parsed?.name ?? text}（/help 查看可用命令）`);
      return false;
    }
    if (!hostCommands.has(result.name)) {
      notice(`/${result.name} 暂未接入（当前可用：/help /clear /new /model /theme /settings /session /compact /export /quit）`);
    }
    return true;
  };

  const telemetry = createDeferredTelemetry(async () => {
    const module = await import("./telemetry-heavy");
    await module.activateTelemetry();
  });

  tui = await withFirstFrame({
    render: () =>
      renderTui({
        ...buildTuiOptions(agent, version, handleCommand, {
          cwd: process.cwd(),
          model: bundle.model,
          models: bundle.models,
          onModelChange: (model) => bundle.setModel(model),
          onConnect: (url, key) => {
            void applyConnection(url, key);
          },
          connection: {
            url: bundle.connection?.baseUrl,
            // 不把真实 key 传给对话框做回显（仅 URL 兜底）。
          },
          reasoningEffort: agent.reasoningEffort,
          onEffortChange: (effort) => {
            agent.setReasoningEffort(effort);
            notice(`思考强度: ${effort}`);
          },
          commandCatalog: registry.list().map((command) => ({
            name: command.name,
            description: command.description,
          })),
          onCommand: handleCommand,
          onSubmitError: (error) => notice(`发送失败：${(error as Error).message}`),
          onAbort: () => agent.abort(),
          // /new：清空真实会话上下文，使下一轮请求不再携带旧消息。
          onNewSession: () => agent.reset(),
          resources: { models: bundle.models.slice(0, 4) },
          telemetry: {
            cwd: process.cwd(),
            branch: detectGitBranch(process.cwd()),
            session: `zeta-${process.pid}`,
            pricing: parseModelPrice(decorateModels([bundle.model])[0]?.price),
          },
        }),
        messages: toRuntimeMessages(agent.state.messages),
      }),
    afterFirstFrame: () => telemetry.start(),
  });

  if (bundle.missing.length > 0) {
    notice(`模型配置缺失：${bundle.missing.join(", ")}；当前使用 echo`);
  }

  try {
    if (args.prompt !== undefined) {
      const initial = startSteer(args.prompt);
      if (initial.accepted) await initial.done;
    }
    await tui.waitForExit();
  } finally {
    await tui.destroy();
  }
  return 0;
}

/**
 * RPC 帧来源：非 TTY 时优先读 stdin 的逐行帧；否则沿用 argv 的单帧。
 * 每行一条 JSON-RPC 帧，空行忽略。
 */
export function collectRpcLines(argvPrompt: string | undefined, stdinText: string, isTTY: boolean): string[] {
  if (!isTTY && stdinText.trim().length > 0) {
    return stdinText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  }
  return argvPrompt !== undefined ? [argvPrompt] : [];
}

export async function readStdinFrames(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** 管道输入修剪为单条提示词；空管道不产生提示词，不伪造用户输入。 */
export function promptFromStdin(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** CLI RPC 唯一生产路径：全量 method / 错误码 / 会话能力均来自 deploy 的 dispatcher。 */
async function runCliRpc(
  bundle: AgentBundle,
  lines: readonly string[],
  writer: ReturnType<typeof createStdoutWriter>,
): Promise<number> {
  let dispatcher: RpcDispatcher;
  try {
    dispatcher = createRpcDispatcher(createCliRpcRuntime(bundle));
  } catch (error) {
    writer.diagnostic(`zeta: RPC 控制面不可用：${(error as Error).message}`);
    return 1;
  }
  let failed = false;
  for (const line of lines) {
    let request;
    try {
      request = decodeRpcRequest(line);
    } catch (error) {
      // 非法帧只写 stderr，stdout 保持纯净（协议通道只承载合法响应）。
      writer.diagnostic(`zeta: RPC 帧解析失败：${(error as Error).message}`);
      failed = true;
      continue;
    }
    try {
      const response = await dispatcher.handle(request);
      writer.write(encodeRpcResponse(response) + "\n");
    } catch (error) {
      writer.diagnostic(`zeta: RPC 处理失败：${(error as Error).message}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

export async function runHeadless(
  args: CliArgs,
  bundle: AgentBundle,
  selection: CliModeSelection,
): Promise<number> {
  const { agent, missing } = bundle;
  const writer = createStdoutWriter({
    write: (chunk) => process.stdout.write(chunk) !== false,
    diagnostic: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
  if (missing.length > 0) {
    writer.diagnostic(`zeta: 模型配置缺失：${missing.join(", ")}；使用 echo`);
  }
  const mode = selection.name;
  // print/json/rpc 都可从管道取输入；TTY 下绝不读取 stdin（会阻塞交互）。
  const stdinText = args.prompt === undefined && process.stdin.isTTY !== true
    ? await readStdinFrames()
    : "";
  const pipedPrompt = promptFromStdin(stdinText);
  const inputs = mode === "rpc"
    ? collectRpcLines(args.prompt, stdinText, process.stdin.isTTY === true)
    : [args.prompt ?? pipedPrompt ?? ""];
  const controlLines: string[] = [];
  for (const line of inputs) {
    const probe = handleProbeFrame(bundle.probes, line);
    if (probe !== undefined) {
      writer.write(probe + "\n");
    } else {
      controlLines.push(line);
    }
  }
  try {
    if (mode === "rpc") return await runCliRpc(bundle, controlLines, writer);
    const opts = {
      prompt: controlLines[0] ?? "",
      protocol: bundle.runtime.protocol,
      lines: controlLines,
      output: (line: string) => writer.write(line + "\n"),
    };
    return await MODES[mode].run(agent, opts);
  } catch (error) {
    writer.diagnostic(`zeta: ${(error as Error).message}`);
    return 1;
  } finally {
    await writer.flush();
  }
}
