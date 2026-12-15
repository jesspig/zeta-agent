import { createHash } from "node:crypto";

interface GoldenVectorCore {
  readonly id: string;
  readonly mode: string;
  readonly argv: readonly string[];
  readonly expectedExitCode: number;
  readonly expectedStdoutLines: readonly string[];
  readonly expectedStderrIncludes?: string;
}

interface GoldenVector extends GoldenVectorCore {
  readonly sha256: string;
}

interface GoldenCorpus {
  readonly schema: 1;
  readonly corpusVersion: number;
  readonly note: string;
  readonly vectors: readonly GoldenVector[];
}

interface GoldenManifestEntry {
  readonly id: string;
  readonly sha256: string;
}

interface GoldenManifest {
  readonly schema: 1;
  readonly corpusVersion: number;
  readonly corpusSha256: string;
  readonly vectors: readonly GoldenManifestEntry[];
}

interface ActualRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const field = (value as Record<string, unknown>)[key];
      if (field !== undefined) out[key] = canonical(field);
    }
    return out;
  }
  return value;
}

function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function hashVector(core: GoldenVectorCore): string {
  return sha256Hex(canonicalStringify(core));
}

export function normalizeStdout(stdout: string): string[] {
  const lines = stdout.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function buildManifest(corpus: GoldenCorpus): GoldenManifest {
  const vectors = corpus.vectors.map((vector) => ({ id: vector.id, sha256: vector.sha256 }));
  const joined = vectors.map((entry) => `${entry.id}:${entry.sha256}`).join("\n");
  return {
    schema: 1,
    corpusVersion: corpus.corpusVersion,
    corpusSha256: sha256Hex(joined),
    vectors,
  };
}

export function verifyManifest(corpus: GoldenCorpus, manifest: GoldenManifest): string[] {
  const problems: string[] = [];
  if (manifest.corpusVersion !== corpus.corpusVersion) {
    problems.push(`corpusVersion 不一致: manifest=${manifest.corpusVersion} corpus=${corpus.corpusVersion}`);
  }
  const recomputed = buildManifest(corpus);
  if (manifest.corpusSha256 !== recomputed.corpusSha256) {
    problems.push("corpusSha256 与语料向量不匹配");
  }
  const manifestById = new Map(manifest.vectors.map((entry) => [entry.id, entry.sha256]));
  for (const vector of corpus.vectors) {
    const { sha256, ...core } = vector;
    if (hashVector(core) !== sha256) problems.push(`向量 ${vector.id} 内容哈希不符（内容被改动）`);
    const listed = manifestById.get(vector.id);
    if (listed === undefined) problems.push(`清单缺向量 ${vector.id}`);
    else if (listed !== sha256) problems.push(`清单中向量 ${vector.id} 哈希不符`);
  }
  for (const entry of manifest.vectors) {
    if (!corpus.vectors.some((vector) => vector.id === entry.id)) problems.push(`清单含未知向量 ${entry.id}`);
  }
  return problems;
}

export function compareVectorOutput(vector: GoldenVectorCore, actual: ActualRun): string[] {
  const problems: string[] = [];
  if (actual.exitCode !== vector.expectedExitCode) {
    problems.push(`退出码不符: 期望 ${vector.expectedExitCode} 实得 ${actual.exitCode}`);
  }
  const actualLines = normalizeStdout(actual.stdout);
  const expectedLines = vector.expectedStdoutLines;
  if (actualLines.length !== expectedLines.length) {
    problems.push(`stdout 行数不符: 期望 ${expectedLines.length} 实得 ${actualLines.length}`);
  } else {
    for (let i = 0; i < expectedLines.length; i += 1) {
      if (actualLines[i] !== expectedLines[i]) {
        problems.push(`stdout 第 ${i + 1} 行不符: 期望 ${JSON.stringify(expectedLines[i])} 实得 ${JSON.stringify(actualLines[i])}`);
        break;
      }
    }
  }
  if (vector.expectedStderrIncludes !== undefined && !actual.stderr.includes(vector.expectedStderrIncludes)) {
    problems.push(`stderr 缺期望片段: ${JSON.stringify(vector.expectedStderrIncludes)}`);
  }
  return problems;
}
