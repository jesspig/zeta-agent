import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runAssemblyProfile,
  runRpcFrame,
  runSbomLockfile,
  runSsePayloads,
} from "./fuzz-targets";

type FuzzSeedExpect = "success" | "declared-error";

interface FuzzSeed {
  readonly id: string;
  readonly input: string;
  readonly expect: FuzzSeedExpect;
  readonly note?: string;
}

interface SeedBook {
  readonly rpcFrame: readonly FuzzSeed[];
  readonly sbomLockfile: readonly FuzzSeed[];
  readonly assemblyProfile: readonly FuzzSeed[];
  readonly ssePayloads: readonly FuzzSeed[];
}

type SeedTarget = keyof SeedBook;

const seedBook = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "fuzz", "seeds.json"), "utf8"),
) as SeedBook;

const targetNames: readonly SeedTarget[] = [
  "rpcFrame",
  "sbomLockfile",
  "assemblyProfile",
  "ssePayloads",
];

function seedById(target: SeedTarget, id: string): FuzzSeed {
  const seed = seedBook[target].find((item) => item.id === id);
  if (seed === undefined) throw new Error("seed not found: " + target + "/" + id);
  return seed;
}

describe("T-05 模糊种子覆盖", () => {
  test("四个目标种子数均不少于 10", () => {
    for (const target of targetNames) {
      expect(seedBook[target].length).toBeGreaterThanOrEqual(10);
    }
    for (const target of targetNames) {
      const ids = seedBook[target].map((seed) => seed.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe("T-05 JSON 帧解码目标", () => {
  test("每种子结构化成功或声明错误，无未声明异常", () => {
    for (const seed of seedBook.rpcFrame) {
      const outcome = runRpcFrame(seed.input);
      expect(outcome.status).not.toBe("undeclared-error");
      expect(outcome.status).toBe(seed.expect);
      if (outcome.status === "success") {
        expect(outcome.value).not.toBeNull();
        expect(typeof outcome.value).toBe("object");
        expect(Array.isArray(outcome.value)).toBe(false);
      }
      if (outcome.status === "declared-error") {
        expect(outcome.category.length).toBeGreaterThan(0);
        expect(outcome.message.length).toBeGreaterThan(0);
      }
    }
  });

  test("合法请求帧解出完整对象", () => {
    const outcome = runRpcFrame(seedById("rpcFrame", "rpc-valid-request").input);
    expect(outcome.status).toBe("success");
    if (outcome.status === "success") {
      expect(outcome.value).toEqual({
        jsonrpc: "2.0",
        id: 1,
        method: "prompt",
        params: { text: "hi" },
      });
    }
  });
});

describe("T-05 清单解码目标", () => {
  test("每种子结构化成功或声明错误，无未声明异常", () => {
    for (const seed of seedBook.sbomLockfile) {
      const outcome = runSbomLockfile(seed.input);
      expect(outcome.status).not.toBe("undeclared-error");
      expect(outcome.status).toBe(seed.expect);
      if (outcome.status === "success") {
        expect(outcome.value.schema).toBe("zeta-sbom-1");
        expect(Array.isArray(outcome.value.components)).toBe(true);
        for (const component of outcome.value.components) {
          expect(component.name.length).toBeGreaterThan(0);
          expect(component.version.length).toBeGreaterThan(0);
          expect(component.integrity.length).toBeGreaterThan(0);
        }
      }
      if (outcome.status === "declared-error") {
        expect(outcome.category.startsWith("SBOM_")).toBe(true);
        expect(outcome.message.length).toBeGreaterThan(0);
      }
    }
  });

  test("单包种子解出占位完整性组件", () => {
    const outcome = runSbomLockfile(seedById("sbomLockfile", "sbom-one-package").input);
    expect(outcome.status).toBe("success");
    if (outcome.status === "success") {
      expect(outcome.value.components).toEqual([
        {
          name: "alpha",
          version: "1.0.0",
          integrity: "sha512-placeholder-alpha",
          kind: "library",
        },
      ]);
    }
  });
});

describe("T-05 值解码目标", () => {
  test("每种子结构化成功或声明错误，无未声明异常", () => {
    for (const seed of seedBook.assemblyProfile) {
      const outcome = runAssemblyProfile(seed.input);
      expect(outcome.status).not.toBe("undeclared-error");
      expect(outcome.status).toBe(seed.expect);
      if (outcome.status === "success") {
        if (seed.input.length > 0) {
          expect(outcome.value).toBe(seed.input);
        } else {
          expect(outcome.value).toBe("local-safe");
        }
      }
      if (outcome.status === "declared-error") {
        expect(outcome.category).toBe("INVALID_PROFILE");
        expect(outcome.message.startsWith("INVALID_PROFILE:")).toBe(true);
      }
    }
  });
});

describe("T-05 SSE 分块解析目标", () => {
  test("每种子真实异步读尽且无未声明异常", async () => {
    for (const seed of seedBook.ssePayloads) {
      const outcome = await runSsePayloads(seed.input, 0);
      expect(outcome.status).not.toBe("undeclared-error");
      expect(outcome.status).toBe(seed.expect);
      if (outcome.status === "success") {
        for (const payload of outcome.value) {
          expect(typeof payload).toBe("string");
          expect(payload.length).toBeGreaterThan(0);
        }
      }
    }
  });

  test("多种字节切分粒度结果与整块喂入一致", async () => {
    const chunkSizes: readonly number[] = [1, 2, 3, 5, 7, 16, 64];
    for (const seed of seedBook.ssePayloads) {
      const whole = await runSsePayloads(seed.input, 0);
      expect(whole.status).toBe("success");
      for (const chunkBytes of chunkSizes) {
        const chunked = await runSsePayloads(seed.input, chunkBytes);
        expect(chunked).toEqual(whole);
      }
    }
  });

  test("已知种子载荷符合探明行为", async () => {
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ["sse-single", ["hello"]],
      ["sse-two-frames", ["one", "two"]],
      ["sse-unicode", ["héllo 🌟"]],
      ["sse-empty-payloads-skipped", ["x"]],
      ["sse-no-trailing-blank-line", []],
      ["sse-crlf-framing", []],
    ];
    for (const entry of cases) {
      const seed = seedById("ssePayloads", entry[0]!);
      const outcome = await runSsePayloads(seed.input, 0);
      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.value).toEqual(entry[1]);
      }
    }
  });
});
