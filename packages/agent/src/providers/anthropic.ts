import type { AgentStreamChunk, AgentStreamRequest } from "../facade";
import { doneChunk, errorChunk, httpError, incompleteStreamChunk } from "./protocol";

export function toAnthropicContent(message: AgentStreamRequest["messages"][number]): unknown {
  if (message.role === "toolResult") {
    return [{
      type: "tool_result",
      tool_use_id: message.toolCallId ?? "call-1",
      content: typeof message.content === "string" ? message.content : JSON.stringify(message.content),
    }];
  }
  if (message.role === "assistant" && message.toolCalls !== undefined && message.toolCalls.length > 0) {
    const blocks: unknown[] = [];
    if (typeof message.content === "string" && message.content.length > 0) {
      blocks.push({ type: "text", text: message.content });
    }
    for (const call of message.toolCalls) {
      let input: unknown = {};
      try { input = JSON.parse(call.arguments) as unknown; } catch { input = {}; }
      blocks.push({ type: "tool_use", id: call.id, name: call.name, input });
    }
    return blocks;
  }
  return typeof message.content === "string" ? message.content : JSON.stringify(message.content);
}

export function toAnthropicTools(tools: AgentStreamRequest["tools"]): unknown[] | undefined {
  if (tools === undefined || tools.length === 0) return undefined;
  return tools.map((schema) => ({
    name: schema.name,
    description: schema.description,
    input_schema: schema.inputSchema !== undefined && typeof schema.inputSchema === "object" && schema.inputSchema !== null
      ? schema.inputSchema
      : {
          type: "object",
          properties: Object.fromEntries(
            schema.parameters.map((parameter) => [parameter.name, { type: parameter.type, description: parameter.description }]),
          ),
          required: schema.parameters.filter((parameter) => parameter.required === true).map((parameter) => parameter.name),
        },
  }));
}

interface AnthropicEvent {
  readonly type?: string;
  readonly index?: number;
  readonly message?: { readonly id?: string; readonly usage?: unknown };
  readonly usage?: unknown;
  readonly error?: { readonly type?: string };
  readonly content_block?: { readonly type?: string; readonly id?: string; readonly name?: string };
  readonly delta?: {
    readonly type?: string;
    readonly text?: string;
    readonly thinking?: string;
    readonly partial_json?: string;
    readonly stop_reason?: string;
  };
}

export async function* parseAnthropicSse(
  body: ReadableStream<Uint8Array>,
  startedAt: number,
): AsyncIterableIterator<AgentStreamChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let responseId: string | undefined;
  let usage: unknown;
  let stopReason = "stop";
  let completed = false;
  const blocks = new Map<number, { id?: string; name: string; json: string }>();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload.length === 0) continue;
          let event: AnthropicEvent;
          try { event = JSON.parse(payload) as AnthropicEvent; } catch { continue; }
          if (event.type === "message_start") {
            if (typeof event.message?.id === "string") responseId = event.message.id;
            if (event.message?.usage !== undefined) usage = event.message.usage;
          } else if (event.type === "message_delta") {
            if (event.usage !== undefined) usage = { ...(typeof usage === "object" && usage !== null ? usage : {}), ...event.usage };
            if (typeof event.delta?.stop_reason === "string") stopReason = event.delta.stop_reason;
          } else if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
            blocks.set(event.index ?? blocks.size, { id: event.content_block.id, name: event.content_block.name ?? "", json: "" });
          } else if (event.type === "content_block_delta") {
            const delta = event.delta;
            if (delta?.type === "text_delta" && typeof delta.text === "string") yield delta.text;
            else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") yield { type: "reasoning", text: delta.thinking };
            else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
              const block = blocks.get(event.index ?? 0);
              if (block !== undefined) block.json += delta.partial_json;
            }
          } else if (event.type === "content_block_stop") {
            const block = blocks.get(event.index ?? 0);
            if (block !== undefined && block.name.length > 0) {
              yield { type: "tool_call", id: block.id, name: block.name, arguments: block.json };
              blocks.delete(event.index ?? 0);
            }
          } else if (event.type === "error") {
            yield errorChunk({ code: event.error?.type ?? "unknown", message: `ANTHROPIC_ERROR ${event.error?.type ?? "unknown"}`, provider: "anthropic", responseId });
            return;
          } else if (event.type === "message_stop") {
            completed = true;
            yield doneChunk(stopReason === "max_tokens" ? "length" : stopReason === "end_turn" || stopReason === "stop_sequence" ? "stop" : "error", { usage, responseId, startedAt });
            return;
          }
        }
      }
    }
    yield completed
      ? doneChunk(stopReason === "max_tokens" ? "length" : "stop", { usage, responseId, startedAt })
      : incompleteStreamChunk("anthropic", { responseId, startedAt });
  } finally {
    reader.releaseLock();
  }
}

export interface AnthropicAdapterConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly provider: string;
}

/** Anthropic Messages 唯一的请求构造与 SSE 解析入口。 */
export function createAnthropicStreamFn(config: AnthropicAdapterConfig, fetchImpl: typeof fetch) {
  return async function* (request: AgentStreamRequest) {
    const startedAt = Date.now();
    const tools = toAnthropicTools(request.tools);
    const response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, "")}/messages`, {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 4096,
        stream: true,
        system: request.messages.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n"),
        messages: request.messages
          .filter((m) => m.role !== "system")
          .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: toAnthropicContent(m) })),
        ...(tools !== undefined ? { tools } : {}),
      }),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });
    if (!response.ok) {
      yield errorChunk(httpError(config.provider, response));
      return;
    }
    if (response.body === null) {
      yield errorChunk({ code: "invalid_response", message: `${config.provider.toUpperCase()}_NO_BODY`, provider: config.provider });
      return;
    }
    yield* parseAnthropicSse(response.body, startedAt);
  };
}
