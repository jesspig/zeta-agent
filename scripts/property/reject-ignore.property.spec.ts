import { describe, expect, test } from "bun:test";
import { decodeRpcFrame, MODES } from "../../packages/agent/src/cli/modes";
import { createAgent, type AgentStreamFn } from "../../packages/agent/src/facade";
import { readSsePayloads } from "../../packages/agent/src/providers/sse-frames";
import { parseArgs } from "../../apps/zeta-cli/src/args";

const SEED = 0x5eeda003;
const ITERATIONS = 128;
const MODE_ITERATIONS = 64;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[randInt(rng, 0, values.length - 1)] as T;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function context(seed: number, iteration: number, input: unknown): string {
  return "seed=" + seed + " iter=" + iteration + " input=" + JSON.stringify(input);
}

function captureThrow(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return errorText(error);
  }
  throw new Error("expected the call to throw but it returned normally");
}

const WORD_PIECES = ["a", "b", "q", "7", "-", "word"] as const;

function genWord(rng: () => number, maxLength: number): string {
  const length = randInt(rng, 1, maxLength);
  let text = "";
  for (let index = 0; index < length; index += 1) text += pick(rng, WORD_PIECES);
  return text;
}

interface RejectCase {
  readonly text: string;
  readonly expectedMessage: string | null;
}

function genRejectCase(rng: () => number): RejectCase {
  const kind = randInt(rng, 0, 4);
  if (kind === 0) {
    return { text: "not-json-" + genWord(rng, 4) + "-" + randInt(rng, 0, 9999), expectedMessage: null };
  }
  if (kind === 1) {
    const valid = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x", pad: genWord(rng, 6) });
    const cut = randInt(rng, 1, valid.length - 1);
    return { text: valid.slice(0, cut), expectedMessage: null };
  }
  if (kind === 2) {
    const items = Array.from({ length: randInt(rng, 0, 4) }, () => randInt(rng, -100, 100));
    return { text: JSON.stringify(items), expectedMessage: "RPC_INVALID_FRAME" };
  }
  if (kind === 3) {
    const scalars = [JSON.stringify(randInt(rng, -1000, 1000)), JSON.stringify(genWord(rng, 5)), "null", "true", JSON.stringify(rng() < 0.5)];
    return { text: pick(rng, scalars), expectedMessage: "RPC_INVALID_FRAME" };
  }
  return { text: "{'id':" + randInt(rng, 0, 100) + "}", expectedMessage: null };
}

function echoAgent() {
  const streamFn: AgentStreamFn = async function* (request) {
    const last = request.messages.at(-1);
    yield "echo:" + String(last?.content ?? "");
  };
  return createAgent({ streamFn });
}

const PAYLOAD_PIECES = ["a", "B", "0", " ", "{", "}", "\"", ":", ",", "提示", "é", "-", "_", "[", "]"] as const;

function genPayload(rng: () => number): string {
  const special = randInt(rng, 0, 9);
  if (special === 0) return "[DONE]";
  if (special === 1) return "";
  if (special === 2) return "   ";
  const length = randInt(rng, 1, 10);
  let text = "";
  for (let index = 0; index < length; index += 1) text += pick(rng, PAYLOAD_PIECES);
  return text;
}

function genNoiseLine(rng: () => number): string {
  const kind = randInt(rng, 0, 7);
  if (kind === 0) return ": heartbeat-" + genWord(rng, 3);
  if (kind === 1) return "event: " + genWord(rng, 3);
  if (kind === 2) return "id: " + randInt(rng, 0, 100000);
  if (kind === 3) return "retry: " + randInt(rng, 0, 5000);
  if (kind === 4) return "";
  if (kind === 5) return "data:";
  if (kind === 6) return " data: " + genWord(rng, 3);
  return "data:   ";
}

function streamFromChunks(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function collectPayloads(text: string, rng: () => number): Promise<string[]> {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const size = randInt(rng, 1, 17);
    chunks.push(bytes.slice(offset, offset + size));
    offset += size;
  }
  if (chunks.length === 0) chunks.push(new Uint8Array(0));
  const payloads: string[] = [];
  for await (const payload of readSsePayloads(streamFromChunks(chunks))) payloads.push(payload);
  return payloads;
}

const MODE_FLAG_PAIRS = [
  ["--headless", "headless"],
  ["--print", "headless"],
  ["--json", "json"],
  ["--rpc", "rpc"],
  ["--daemon", "daemon"],
  ["--remote", "remote"],
] as const;

const INFO_FLAGS = ["--help", "-h", "--version", "-v", "--capabilities", "--dump-config"] as const;

describe("property: rejection and ignoring", () => {
  test("decodeRpcFrame rejects non-JSON text and JSON non-objects", () => {
    const rng = mulberry32(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const rejectCase = genRejectCase(rng);
      try {
        let message: string | null = null;
        try {
          decodeRpcFrame(rejectCase.text);
        } catch (error) {
          message = errorText(error);
        }
        expect(message).not.toBeNull();
        if (rejectCase.expectedMessage !== null) expect(message).toBe(rejectCase.expectedMessage);
      } catch (error) {
        throw new Error(context(SEED, iteration, rejectCase) + " :: " + errorText(error));
      }
    }
  });

  test("counterexample: incomplete object frames pass decodeRpcFrame unchanged", () => {
    const rng = mulberry32(SEED + 1);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const frame: Record<string, unknown> = {
        jsonrpc: rng() < 0.5 ? "2.0" : "9.9",
        id: pick(rng, [randInt(rng, 0, 1000), "id-" + randInt(rng, 0, 100), true, null]),
        method: pick(rng, [genWord(rng, 4), randInt(rng, 0, 100), null]),
        params: { text: genWord(rng, 4) },
      };
      const dropped = pick(rng, ["jsonrpc", "id", "method"] as const);
      delete frame[dropped];
      try {
        expect(decodeRpcFrame(JSON.stringify(frame))).toEqual(frame);
      } catch (error) {
        throw new Error(context(SEED + 1, iteration, frame) + " :: " + errorText(error));
      }
    }
  });

  test("rpc mode rejects structurally invalid requests", async () => {
    const rng = mulberry32(SEED + 2);
    const agent = echoAgent();
    for (let iteration = 0; iteration < MODE_ITERATIONS; iteration += 1) {
      const kind = randInt(rng, 0, 5);
      let frame: Record<string, unknown>;
      let expectedMessage: string;
      if (kind === 0) {
        frame = { jsonrpc: "2.0", method: "prompt", params: { text: "x" } };
        expectedMessage = "RPC_INVALID_REQUEST";
      } else if (kind === 1) {
        frame = { jsonrpc: "2.0", id: pick(rng, ["id-" + randInt(rng, 0, 999), true, null]), method: "prompt", params: { text: "x" } };
        expectedMessage = "RPC_INVALID_REQUEST";
      } else if (kind === 2) {
        frame = { jsonrpc: "2.0", id: randInt(rng, 0, 100000), params: { text: "x" } };
        expectedMessage = "RPC_INVALID_REQUEST";
      } else if (kind === 3) {
        frame = { jsonrpc: "2.0", id: randInt(rng, 0, 100000), method: pick(rng, [randInt(rng, 0, 100), true, null]), params: { text: "x" } };
        expectedMessage = "RPC_INVALID_REQUEST";
      } else if (kind === 4) {
        frame = { jsonrpc: pick(rng, ["1.0", "", 2, null]), id: randInt(rng, 0, 100000), method: "prompt", params: { text: "x" } };
        expectedMessage = "RPC_INVALID_REQUEST";
      } else {
        frame = { jsonrpc: "2.0", id: randInt(rng, 0, 100000), method: pick(rng, ["prompt", "continue"] as const), params: { other: randInt(rng, 0, 100) } };
        expectedMessage = "RPC_INVALID_PARAMS";
      }
      try {
        let message: string | null = null;
        try {
          await MODES.rpc.run(agent, { lines: [JSON.stringify(frame)], output: () => undefined });
        } catch (error) {
          message = errorText(error);
        }
        expect(message).not.toBeNull();
        expect(message).toBe(expectedMessage);
      } catch (error) {
        throw new Error(context(SEED + 2, iteration, frame) + " :: " + errorText(error));
      }
    }
  });

  test("rpc mode errors unknown methods and answers valid prompts", async () => {
    const rng = mulberry32(SEED + 3);
    const agent = echoAgent();
    for (let iteration = 0; iteration < MODE_ITERATIONS; iteration += 1) {
      const unknownMethod = rng() < 0.5;
      const id = randInt(rng, 0, 1000000);
      const method = unknownMethod ? "m-" + genWord(rng, 4) : "prompt";
      const frame = { jsonrpc: "2.0", id, method, params: { text: genWord(rng, 5) } };
      try {
        const lines: string[] = [];
        const code = await MODES.rpc.run(agent, {
          lines: [JSON.stringify(frame)],
          output: (line) => {
            lines.push(line);
          },
        });
        expect(code).toBe(0);
        expect(lines.length).toBe(1);
        const parsed = JSON.parse(lines[0] as string) as {
          readonly id?: unknown;
          readonly jsonrpc?: unknown;
          readonly error?: { readonly code?: unknown };
          readonly result?: { readonly messages?: readonly unknown[] };
        };
        expect(parsed.id).toBe(id);
        expect(parsed.jsonrpc).toBe("2.0");
        if (unknownMethod) {
          expect(parsed.error?.code).toBe(-32601);
        } else {
          expect(parsed.error).toBeUndefined();
          expect(parsed.result?.messages?.length).toBeGreaterThan(0);
        }
      } catch (error) {
        throw new Error(context(SEED + 3, iteration, frame) + " :: " + errorText(error));
      }
    }
  });

  test("sse payloads ignore noise lines and survive arbitrary chunking", async () => {
    const rng = mulberry32(SEED + 4);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const frames: string[] = [];
      const expected: string[] = [];
      const frameCount = randInt(rng, 1, 4);
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
        const lines: string[] = [];
        const noiseCount = randInt(rng, 0, 3);
        for (let noiseIndex = 0; noiseIndex < noiseCount; noiseIndex += 1) lines.push(genNoiseLine(rng));
        const dataCount = randInt(rng, 0, 3);
        for (let dataIndex = 0; dataIndex < dataCount; dataIndex += 1) {
          const payload = genPayload(rng);
          lines.push(rng() < 0.5 ? "data: " + payload : "data:" + payload);
          const trimmed = payload.trim();
          if (trimmed.length > 0) expected.push(trimmed);
        }
        frames.push(lines.join("\n") + "\n\n");
      }
      let text = frames.join("");
      let droppedTail: string | null = null;
      if (rng() < 0.34) {
        droppedTail = "data: tail-" + genWord(rng, 4);
        text += droppedTail;
      }
      try {
        const collected = await collectPayloads(text, rng);
        expect(collected).toEqual(expected);
      } catch (error) {
        throw new Error(context(SEED + 4, iteration, { text, droppedTail }) + " :: " + errorText(error));
      }
    }
  });

  test("parseArgs rejects unknown options", () => {
    const rng = mulberry32(SEED + 5);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const option = "--frobnicate-" + randInt(rng, 0, 100000) + "-" + genWord(rng, 4);
      const argv = rng() < 0.5 ? [option] : [genWord(rng, 4), option];
      try {
        const message = captureThrow(() => parseArgs(argv));
        expect(message).toContain("UNKNOWN_OPTION");
        expect(message).toContain(option);
      } catch (error) {
        throw new Error(context(SEED + 5, iteration, argv) + " :: " + errorText(error));
      }
    }
  });

  test("parseArgs rejects combined mode flags", () => {
    const rng = mulberry32(SEED + 6);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const first = pick(rng, MODE_FLAG_PAIRS);
      const second = rng() < 0.25 ? first : pick(rng, MODE_FLAG_PAIRS.filter((pair) => pair[0] !== first[0]));
      const argv = [first[0], second[0]];
      try {
        const message = captureThrow(() => parseArgs(argv));
        expect(message).toContain("MUTUALLY_EXCLUSIVE_FLAGS");
        expect(message).toContain(first[0]);
        expect(message).toContain(second[0]);
      } catch (error) {
        throw new Error(context(SEED + 6, iteration, argv) + " :: " + errorText(error));
      }
    }
  });

  test("parseArgs rejects combined info flags", () => {
    const rng = mulberry32(SEED + 7);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const first = pick(rng, INFO_FLAGS);
      const second = pick(rng, INFO_FLAGS.filter((flag) => flag !== first));
      const argv = [first, second];
      try {
        const message = captureThrow(() => parseArgs(argv));
        expect(message).toContain("MUTUALLY_EXCLUSIVE_FLAGS");
        expect(message).toContain(first);
        expect(message).toContain(second);
      } catch (error) {
        throw new Error(context(SEED + 7, iteration, argv) + " :: " + errorText(error));
      }
    }
  });

  test("parseArgs maps single flags and prompt text", () => {
    const rng = mulberry32(SEED + 8);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const kind = randInt(rng, 0, 2);
      const pair = pick(rng, MODE_FLAG_PAIRS);
      const words = Array.from({ length: randInt(rng, 1, 3) }, () => "w" + genWord(rng, 4));
      const token = "-" + pick(rng, ["a", "b", "x", "z"] as const) + genWord(rng, 3);
      const input = kind === 0 ? [pair[0]] : kind === 1 ? words : [token];
      try {
        if (kind === 0) {
          const parsed = parseArgs([pair[0]]);
          expect(parsed.mode).toBe(pair[1]);
          expect(parsed.prompt).toBeUndefined();
        } else if (kind === 1) {
          const parsed = parseArgs(words);
          expect(parsed.mode).toBe("tui");
          expect(parsed.prompt).toBe(words.join(" "));
        } else {
          const parsed = parseArgs([token]);
          expect(parsed.mode).toBe("tui");
          expect(parsed.prompt).toBe(token);
          expect(parsed.help).toBe(false);
        }
      } catch (error) {
        throw new Error(context(SEED + 8, iteration, input) + " :: " + errorText(error));
      }
    }
  });
});
