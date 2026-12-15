import { describe, expect, test } from "bun:test";
import { defineKey } from "../../packages/framework/src/index";

const SEED = 0x5eeda002;
const ITERATIONS = 128;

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

interface KeyIdentity {
  readonly namespace: string;
  readonly name: string;
  readonly description: string | undefined;
}

function identityOf(key: { readonly namespace: string; readonly name: string; readonly symbol: symbol }): KeyIdentity {
  return { namespace: key.namespace, name: key.name, description: key.symbol.description };
}

function expectedIdentity(namespaceInput: string, nameInput: string | undefined): KeyIdentity {
  let namespace = namespaceInput;
  let name: string;
  if (nameInput === undefined) {
    const colon = namespace.lastIndexOf(":");
    if (colon > 0) {
      name = namespace.slice(colon + 1);
      namespace = namespace.slice(0, colon);
    } else {
      name = "";
    }
  } else {
    name = nameInput;
  }
  if (!namespace.startsWith("@")) namespace = "@" + namespace;
  const cleanName = name.replace(/^:+|:+$/g, "");
  return {
    namespace,
    name: cleanName,
    description: cleanName.length > 0 ? namespace + ":" + cleanName : namespace,
  };
}

const WORD_PIECES = ["a", "b", "x", "k7", "prop", "9", "-", "mid"] as const;

function genWord(rng: () => number, maxLength: number): string {
  const length = randInt(rng, 1, maxLength);
  let text = "";
  for (let index = 0; index < length; index += 1) text += pick(rng, WORD_PIECES);
  return text;
}

function genNamespace(rng: () => number): string {
  const kind = randInt(rng, 0, 5);
  if (kind === 0) return "";
  if (kind === 1) return genWord(rng, 4);
  if (kind === 2) return "@" + genWord(rng, 4);
  if (kind === 3) return "@zeta-agent/prop-" + genWord(rng, 3);
  if (kind === 4) return genWord(rng, 3) + ":" + genWord(rng, 3);
  return "@" + genWord(rng, 3) + "/" + genWord(rng, 3);
}

function genName(rng: () => number): string {
  const kind = randInt(rng, 0, 5);
  const word = genWord(rng, 4);
  if (kind === 0) return "";
  if (kind === 1) return word;
  if (kind === 2) return word + "-" + genWord(rng, 2);
  if (kind === 3) return "::" + word + "::";
  if (kind === 4) return ":" + word;
  return rng() < 0.5 ? ":" : word + ":";
}

function genPlainNamespace(rng: () => number): string {
  const kind = randInt(rng, 0, 2);
  if (kind === 0) return genWord(rng, 4);
  if (kind === 1) return "@" + genWord(rng, 4);
  return "@zeta-agent/prop-" + genWord(rng, 3);
}

describe("property: coeffect key naming", () => {
  test("two-argument form matches the identity oracle for random inputs", () => {
    const rng = mulberry32(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const namespace = genNamespace(rng);
      const name = genName(rng);
      const input = { namespace, name };
      try {
        const key = defineKey(namespace, name);
        expect(identityOf(key)).toEqual(expectedIdentity(namespace, name));
      } catch (error) {
        throw new Error(context(SEED, iteration, input) + " :: " + errorText(error));
      }
    }
  });

  test("qualified one-argument form agrees with the two-argument form", () => {
    const rng = mulberry32(SEED + 1);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const namespace = genPlainNamespace(rng);
      const name = genWord(rng, 4);
      const input = { namespace, name };
      try {
        const twoArg = defineKey(namespace, name);
        const qualified = defineKey(namespace + ":" + name);
        expect(identityOf(twoArg)).toEqual(expectedIdentity(namespace, name));
        expect(identityOf(qualified)).toEqual(identityOf(twoArg));
        expect(qualified.symbol).not.toBe(twoArg.symbol);
      } catch (error) {
        throw new Error(context(SEED + 1, iteration, input) + " :: " + errorText(error));
      }
    }
  });

  test("same input stabilizes identity, different input changes it", () => {
    const rng = mulberry32(SEED + 2);
    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const namespace = genNamespace(rng);
      const nameA = "k" + randInt(rng, 0, 1000000);
      const nameB = nameA + "-" + randInt(rng, 1, 9);
      const otherNamespace = namespace + "-alt9";
      const input = { namespace, nameA, nameB, otherNamespace };
      try {
        const first = defineKey(namespace, nameA);
        const again = defineKey(namespace, nameA);
        expect(identityOf(again)).toEqual(identityOf(first));
        expect(again.symbol.description).toBe(first.symbol.description);
        expect(again.symbol).not.toBe(first.symbol);
        const otherName = defineKey(namespace, nameB);
        expect(otherName.symbol.description).not.toBe(first.symbol.description);
        const otherNs = defineKey(otherNamespace, nameA);
        expect(otherNs.symbol.description).not.toBe(first.symbol.description);
      } catch (error) {
        throw new Error(context(SEED + 2, iteration, input) + " :: " + errorText(error));
      }
    }
  });

  test("counterexample: degenerate names are accepted, never rejected", () => {
    const edges: readonly (readonly [string, string | undefined])[] = [
      ["", undefined],
      ["", ""],
      [":", undefined],
      ["::", undefined],
      ["@", undefined],
      [":lead", undefined],
      ["a:b:c", undefined],
      ["@zeta-agent/prop-x", ""],
      ["plain-ns", "a"],
      ["ns", ""],
      ["ns", ":"],
      ["ns", "::x::"],
      ["ns", ":x"],
    ];
    for (let iteration = 0; iteration < edges.length; iteration += 1) {
      const [namespace, name] = edges[iteration] as readonly [string, string | undefined];
      try {
        const key = name === undefined ? defineKey(namespace) : defineKey(namespace, name);
        expect(identityOf(key)).toEqual(expectedIdentity(namespace, name));
      } catch (error) {
        throw new Error(context(SEED + 3, iteration, { namespace, name }) + " :: " + errorText(error));
      }
    }
  });
});
