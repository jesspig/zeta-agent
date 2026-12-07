import type { AgentStreamChunk, AgentStreamRequest } from "../facade";
import { doneChunk, errorChunk, httpError, incompleteStreamChunk } from "./protocol";
import { readSsePayloads } from "./sse-frames";

function googleResponseValue(content: unknown): unknown {
  if (content === undefined || content === null) return {};
  if (typeof content === "string") return { output: content };
  return content;
}

function toGoogleContents(messages: ReadonlyArray<AgentStreamRequest["messages"][number]>): unknown[] {
  const contents: unknown[] = [];
  let responses: unknown[] = [];
  const flushResponses = (): void => {
    if (responses.length === 0) return;
    contents.push({ role: "user", parts: responses });
    responses = [];
  };
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "toolResult") {
      responses.push({
        functionResponse: {
          ...(typeof message.toolCallId === "string" && message.toolCallId.length > 0 ? { id: message.toolCallId } : {}),
          name: message.toolName ?? "",
          response: googleResponseValue(message.content),
        },
      });
      continue;
    }
    flushResponses();
    if (message.role === "assistant" && message.toolCalls !== undefined && message.toolCalls.length > 0) {
      const parts: unknown[] = [];
      if (typeof message.content === "string" && message.content.length > 0) parts.push({ text: message.content });
      for (const call of message.toolCalls) {
        let args: unknown = {};
        try { args = JSON.parse(call.arguments) as unknown; } catch { args = {}; }
        parts.push({
          functionCall: {
            ...(typeof call.id === "string" && call.id.length > 0 ? { id: call.id } : {}),
            name: call.name,
            args,
          },
        });
      }
      contents.push({ role: "model", parts });
      continue;
    }
    contents.push({
      role: message.role === "assistant" ? "model" : message.role,
      parts: [{ text: typeof message.content === "string" ? message.content : JSON.stringify(message.content) }],
    });
  }
  flushResponses();
  return contents;
}

interface GoogleEvent {
  readonly responseId?: string;
  readonly usageMetadata?: unknown;
  readonly candidates?: readonly {
    readonly finishReason?: string;
    readonly content?: {
      readonly parts?: readonly {
        readonly text?: string;
        readonly thought?: boolean;
        readonly functionCall?: { readonly name?: string; readonly args?: unknown };
      }[];
    };
  }[];
}

export async function* parseGoogleSse(
  body: ReadableStream<Uint8Array>,
  startedAt: number,
): AsyncIterableIterator<AgentStreamChunk> {
  let responseId: string | undefined;
  let usage: unknown;
  let finishReason: string | undefined;
  let callSeq = 0;

  for await (const payload of readSsePayloads(body)) {
    let event: GoogleEvent;
    try { event = JSON.parse(payload) as GoogleEvent; } catch { continue; }
    responseId = event.responseId ?? responseId;
    usage = event.usageMetadata ?? usage;
    for (const candidate of event.candidates ?? []) {
      finishReason = candidate.finishReason ?? finishReason;
      for (const part of candidate.content?.parts ?? []) {
        if (typeof part.text === "string" && part.text.length > 0) {
          yield part.thought === true ? { type: "reasoning", text: part.text } : part.text;
        }
        if (part.functionCall !== undefined && typeof part.functionCall.name === "string") {
          callSeq += 1;
          yield {
            type: "tool_call",
            id: `google-call-${callSeq}`,
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args ?? {}),
          };
        }
      }
    }
  }
  if (finishReason === undefined) {
    yield incompleteStreamChunk("google", { responseId, startedAt });
  } else {
    const stopReason = finishReason === "MAX_TOKENS" ? "length" : finishReason === "STOP" ? "stop" : "error";
    yield doneChunk(stopReason, { usage, responseId, startedAt });
  }
}

interface GoogleAdapterConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly provider: string;
}

/** Google GenerateContent 唯一入口：密钥只走 x-goog-api-key 头，URL 永不携带密钥。 */
export function createGoogleStreamFn(config: GoogleAdapterConfig, fetchImpl: typeof fetch) {
  return async function* (request: AgentStreamRequest) {
    const startedAt = Date.now();
    const tools =
      request.tools === undefined || request.tools.length === 0
        ? undefined
        : [{
            functionDeclarations: request.tools.map((schema) => ({
              name: schema.name,
              description: schema.description,
              parameters: {
                type: "OBJECT",
                properties: Object.fromEntries(
                  schema.parameters.map((parameter) => [parameter.name, { type: parameter.type.toUpperCase(), description: parameter.description }]),
                ),
                required: schema.parameters.filter((p) => p.required === true).map((p) => p.name),
              },
            })),
          }];
    const response = await fetchImpl(
      `${config.baseUrl.replace(/\/+$/, "")}/models/${config.model}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { "x-goog-api-key": config.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: toGoogleContents(request.messages),
          ...(request.messages.some((m) => m.role === "system")
            ? {
                system_instruction: {
                  parts: [{
                    text: request.messages
                      .filter((m) => m.role === "system")
                      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
                      .join("\n"),
                  }],
                },
              }
            : {}),
          ...(tools !== undefined ? { tools } : {}),
        }),
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      },
    );
    if (!response.ok) {
      yield errorChunk(httpError(config.provider, response));
      return;
    }
    if (response.body === null) {
      yield errorChunk({ code: "invalid_response", message: `${config.provider.toUpperCase()}_NO_BODY`, provider: config.provider });
      return;
    }
    yield* parseGoogleSse(response.body, startedAt);
  };
}
