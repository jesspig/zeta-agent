import { describe, expect, test } from "bun:test";
import { decodeRpcFrame, encodeRpcRequest } from "../../packages/agent/src/cli/modes";

const SEED = 0x5eeda001;
const ITERATIONS = 128;

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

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

const STRING_PIECES = ["a", "Z", "0", " ", "-", "_", ".", "/", "提示", "🚀", "é", "操作", "\"", "\\", "\n", ""] as const;

function genString(rng: () => number, maxLength: number): string {
  const length = randInt(rng, 0, maxLength);
  let text = "";
  for (let index = 0; index < length; index += 1) text += pick(rng, STRING_PIECES);
  return text;
}

function genJsonValue(rng: () => number, depth: number): JsonValue {
  const kind = randInt(rng, 0, depth > 0 ? 5 : 3);
  if (kind === 0) return null;
  if (kind === 1) return rng() < 0.5;
  if (kind === 2) return randInt(rng, -1000000, 1000000);
  if (kind === 3) return genString(rng, 10);
  if (kind === 4) return Array.from({ length: randInt(rng, 0, 4) }, () => genJsonValue(rng, depth - 1));
  const record: { [key: string]: JsonValue } = {};
  const size = randInt(rng, 0, 4);
  for (let index = 0; index < size; index += 1) record[genString(rng, 6)] = genJsonValue(rng, depth - 1);
  return record;
}

function genRecord(rng: () => number, depth: number): { [key: string]: JsonValue } {
  const record: { [key: string]: JsonValue } = {};
  const size = randInt(rng, 0, 4);
  for (let index = 0; index < size; index += 1) record[genString(rng, 6)] = genJsonValue(rng, depth - 1);
  return record;
}

function genId(rng: () => number): number {
  const kind = randInt(rng, 0, 4);
  if (kind === 0) return 0;
  if (kind === 1) return randInt(rng, -1000, 1000);
  if (kind === 2) return randInt(rng, 0, 2147483647);
  if (kind === 3) return Math.floor(rng() * 1000000000000000);
  return randInt(rng, -100000, 100000) / 2;
}

interface GeneratedRequest {
  readonly id: number;
  readonly method: string;
  readonly params?: { [key: string]: JsonValue };
}

function genRequest(rng: () => number): GeneratedRequest {
  const withParams = rng() < 0.8;
  return {
    id: genId(rng),
    method: genString(rng, 12),
    ...(withParams ? { params: genRecord(rng, 3) } : {}),
  };
}

describe("property: rpc serialization roundtrip", () => {
  test("random legal requests survive encode then decode unchanged", () => {
    const rng = mulberry32(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const request = genRequest(rng);
      const withParams = request.params !== undefined;
      try {
        const encoded = encodeRpcRequest(request);
        const decoded = decodeRpcFrame(encoded);
        expect(decoded.jsonrpc).toBe("2.0");
        expect(decoded.id).toBe(request.id);
        expect(decoded.method).toBe(request.method);
        if (withParams) {
          expect(decoded.params).toEqual(request.params);
        } else {
          expect("params" in decoded).toBe(false);
        }
        const expected: Record<string, unknown> = {
          jsonrpc: "2.0",
          id: request.id,
          method: request.method,
          ...(withParams ? { params: request.params } : {}),
        };
        expect(decoded).toEqual(expected);
        expect(encodeRpcRequest(request)).toBe(encoded);
      } catch (error) {
        throw new Error(context(SEED, iteration, request) + " :: " + errorText(error));
      }
    }
  });

  test("double roundtrip is stable", () => {
    const rng = mulberry32(SEED + 1);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const request = genRequest(rng);
      try {
        const once = decodeRpcFrame(encodeRpcRequest(request));
        const rebuilt = {
          id: once.id as number,
          method: once.method as string,
          ...("params" in once ? { params: once.params as { [key: string]: JsonValue } } : {}),
        };
        const twice = decodeRpcFrame(encodeRpcRequest(rebuilt));
        expect(twice).toEqual(once);
      } catch (error) {
        throw new Error(context(SEED + 1, iteration, request) + " :: " + errorText(error));
      }
    }
  });

  test("counterexample: values JSON cannot represent are encoded lossily", () => {
    const rng = mulberry32(SEED + 2);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const key = "k" + randInt(rng, 0, 999999);
      const badId = rng() < 0.5 ? Number.NaN : Number.POSITIVE_INFINITY;
      const request = { id: badId, method: "m", params: { [key]: undefined } };
      try {
        const decoded = decodeRpcFrame(encodeRpcRequest(request));
        expect(decoded.id).toBeNull();
        expect(key in (decoded.params as Record<string, unknown>)).toBe(false);
      } catch (error) {
        throw new Error(context(SEED + 2, iteration, { key, badId: String(badId) }) + " :: " + errorText(error));
      }
    }
  });
});
