/**
 * 逐个产出 SSE 帧中的 data: 负载。
 *
 * 与各 provider 既有解析保持一致：按空行切帧、只取 data: 行、trim 后跳过空负载，
 * 流结束时未闭合的尾帧丢弃（不臆造缺失事件）。
 */
export async function* readSsePayloads(body: ReadableStream<Uint8Array>): AsyncIterableIterator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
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
          yield payload;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
