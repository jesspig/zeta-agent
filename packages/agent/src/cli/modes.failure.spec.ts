import { describe, expect, test } from "bun:test";
import { createAgent } from "../facade";
import { AGENT_ERROR_CODES } from "../facade/types.stream";
import { MODES } from "./modes";

/** CR-09 / T-13：模型失败必须以非零退出码和结构化错误码暴露，不做文本嗅探。 */
describe("T-09 非交互失败语义", () => {
  test("print 模式遇到失败返回非零退出码", async () => {
    const agent = createAgent({
      streamFn: async function* () { throw new Error("OPENAI_HTTP_401"); },
    });
    const lines: string[] = [];
    const code = await MODES.print.run(agent, {
      prompt: "hi",
      output: (line) => lines.push(line),
    });
    expect(code).not.toBe(0);
  });

  test("print 模式正文含 Error: 文本但运行成功时返回 0", async () => {
    const agent = createAgent({
      streamFn: async function* () { yield "Error: just text"; },
    });
    const code = await MODES.print.run(agent, {
      prompt: "hi",
      output: () => {},
    });
    expect(code).toBe(0);
  });

  test("RPC 遇到失败返回带结构化 code 的 error 帧而非 result", async () => {
    const agent = createAgent({
      streamFn: async function* () { throw new Error("OPENAI_HTTP_401"); },
    });
    const lines: string[] = [];
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "prompt", params: { text: "hi" } });
    await MODES.rpc.run(agent, { lines: [request], output: (line) => lines.push(line) });
    const frame = JSON.parse(lines.at(-1) ?? "{}");
    expect(frame.error).toBeDefined();
    expect(frame.result).toBeUndefined();
    expect(frame.error.data.code).toBe(AGENT_ERROR_CODES.PROVIDER_FAILED);
    expect(frame.error.code).toBe(-32010);
  });
});
