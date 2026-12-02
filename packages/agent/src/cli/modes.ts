import type { Agent, AgentMessage } from "../facade";
import { encodeControlFrame, type RuntimeProtocol } from "../assembly/protocol";
import { AGENT_ERROR_CODES, type AgentRunErrorCode } from "../facade/types.stream";

export type ModeName = "interactive" | "print" | "json" | "rpc";

export const MODE_NAMES: readonly ModeName[] = Object.freeze([
  "interactive",
  "print",
  "json",
  "rpc",
]);

export interface ModeOptions {
  readonly prompt?: string;
  readonly lines?: readonly string[];
  readonly output?: (line: string) => void;
  readonly tty?: boolean;
  /** 统一 session/control/event 协议；四种模式都经它访问运行时。 */
  readonly protocol?: RuntimeProtocol;
}

export interface ModePlugin {
  readonly name: ModeName;
  readonly requiresTTY: boolean;
  run(agent: Agent, opts?: ModeOptions): Promise<number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface RpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export function encodeRpcFrame(frame: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ jsonrpc: "2.0", ...frame });
}

export function encodeRpcRequest(request: {
  readonly id: number;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
}): string {
  return encodeRpcFrame(request);
}

export function decodeRpcFrame(line: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed)) throw new Error("RPC_INVALID_FRAME");
  return parsed;
}

/** 结构化运行错误码到 JSON-RPC 数值码的投影；不读取任何消息文本。 */
const RUN_ERROR_RPC_CODES: Readonly<Record<AgentRunErrorCode, number>> = {
  [AGENT_ERROR_CODES.PROVIDER_FAILED]: -32010,
  [AGENT_ERROR_CODES.TOOL_FAILED]: -32011,
  [AGENT_ERROR_CODES.RUN_FAILED]: -32012,
};

function runErrorCode(value: unknown): number {
  return typeof value === "string" && value in RUN_ERROR_RPC_CODES
    ? RUN_ERROR_RPC_CODES[value as AgentRunErrorCode]
    : -32000;
}

async function runTranscript(
  agent: Agent,
  opts: ModeOptions,
  format: "print" | "json"
): Promise<number> {
  const output = opts.output ?? (() => {});
  const dispose = agent.subscribe((event) => {
    if (format === "json") {
      output(JSON.stringify(event));
      return;
    }
    if (event.type === "message_end") {
      output(`${event.message.role}: ${String(event.message.content)}`);
    }
    if (event.type === "tool_execution_end") {
      output(`tool ${event.toolName}: ${event.isError ? "error" : "ok"}`);
    }
  });
  let failed = false;
  try {
    const text = opts.prompt ?? opts.lines?.[0] ?? "";
    if (opts.protocol !== undefined) {
      const result = await opts.protocol.control.dispatch(encodeControlFrame({ action: "prompt", text }));
      failed = !result.ok;
    } else {
      const result = await agent.prompt(text);
      failed = !result.ok;
      await agent.waitForIdle();
    }
  } finally {
    dispose();
  }
  return failed ? 1 : 0;
}

async function runInteractive(agent: Agent, opts: ModeOptions): Promise<number> {
  const output = opts.output ?? (() => {});
  const prompts =
    opts.lines !== undefined && opts.lines.length > 0
      ? opts.lines
      : opts.prompt !== undefined
        ? [opts.prompt]
        : [];
  for (const text of prompts) {
    output(`> ${text}`);
    let messages: readonly AgentMessage[];
    if (opts.protocol !== undefined) {
      const result = await opts.protocol.control.dispatch(encodeControlFrame({ action: "prompt", text }));
      messages = result.messages ?? agent.state.messages;
    } else {
      messages = (await agent.prompt(text)).messages;
      await agent.waitForIdle();
    }
    for (const message of messages) {
      if (message.role === "assistant") output(String(message.content));
    }
  }
  return 0;
}

async function runRpc(agent: Agent, opts: ModeOptions): Promise<number> {
  const output = opts.output ?? (() => {});
  for (const line of opts.lines ?? []) {
    const frame = decodeRpcFrame(line);
    if (
      frame.jsonrpc !== "2.0" ||
      typeof frame.id !== "number" ||
      typeof frame.method !== "string"
    ) {
      throw new Error("RPC_INVALID_REQUEST");
    }
    const id = frame.id;
    const method = frame.method;
    if (method === "prompt" || method === "continue") {
      const params = isRecord(frame.params) ? frame.params : undefined;
      let messages: readonly AgentMessage[];
      let errorCode: string | undefined;
      let errorMessage: string | undefined;
      if (opts.protocol !== undefined) {
        const text = method === "prompt" ? params?.text : undefined;
        if (method === "prompt" && typeof text !== "string") throw new Error("RPC_INVALID_PARAMS");
        const result = await opts.protocol.dispatch(
          method === "prompt"
            ? encodeControlFrame({ action: "prompt", text: text as string })
            : encodeControlFrame({ action: "continue" })
        );
        if (!result.ok) {
          errorCode = result.errorCode ?? AGENT_ERROR_CODES.RUN_FAILED;
          errorMessage = result.error;
        }
        messages = result.messages ?? agent.state.messages;
      } else {
        const text = params?.text;
        if (typeof text !== "string") throw new Error("RPC_INVALID_PARAMS");
        const result = method === "prompt"
          ? await agent.prompt(text)
          : await agent.continue();
        if (!result.ok) {
          errorCode = result.error.code;
          errorMessage = result.error.message;
        }
        messages = result.messages;
        await agent.waitForIdle();
      }
      if (errorCode !== undefined) {
        output(encodeRpcFrame({ id, error: {
          code: runErrorCode(errorCode),
          message: errorMessage ?? errorCode,
          data: { code: errorCode },
        } }));
        continue;
      }
      output(
        encodeRpcFrame({
          id,
          result: {
            messages: messages.map((message) => ({
              role: message.role,
              content: message.content,
            })),
          },
        })
      );
      continue;
    }
    output(encodeRpcFrame({ id, error: { code: -32601, message: "METHOD_NOT_FOUND" } }));
  }
  return 0;
}

export const MODES: Record<ModeName, ModePlugin> = {
  interactive: {
    name: "interactive",
    requiresTTY: true,
    run: (agent, opts = {}) => runInteractive(agent, opts),
  },
  print: {
    name: "print",
    requiresTTY: false,
    run: (agent, opts = {}) => runTranscript(agent, opts, "print"),
  },
  json: {
    name: "json",
    requiresTTY: false,
    run: (agent, opts = {}) => runTranscript(agent, opts, "json"),
  },
  rpc: {
    name: "rpc",
    requiresTTY: false,
    run: (agent, opts = {}) => runRpc(agent, opts),
  },
};

export function modeNames(): ModeName[] {
  return [...MODE_NAMES];
}

export function selectMode(name: string): ModePlugin {
  if (!Object.prototype.hasOwnProperty.call(MODES, name)) {
    throw new Error(`UNKNOWN_MODE: ${name}`);
  }
  return MODES[name as ModeName] as ModePlugin;
}

export interface CliFacade {
  selectMode(name: string): ModePlugin;
  run(name: string, agent: Agent, opts?: ModeOptions): Promise<number>;
}

export function createCliFacade(): CliFacade {
  return {
    selectMode,
    run(name, agent, opts = {}) {
      return selectMode(name).run(agent, opts);
    },
  };
}
