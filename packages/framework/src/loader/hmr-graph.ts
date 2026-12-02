import { createHash } from "node:crypto";
import type { FileReader, FileSignature, GraphAnalysis, ImportGraph } from "./hmr-types";

/** 输入闭包 digest：sha256 十六进制。 */
export function digestText(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** 文件签名 = 路径 + 内容 digest；事务前登记，flush 时与真实内容核对。 */
export function signFile(path: string, read: FileReader): FileSignature {
  const content = read(path);
  if (content === undefined) throw new Error(`HMR_FILE_MISSING: ${path}`);
  return { path, digest: digestText(content) };
}

export function normalizePath(path: string): string {
  const withSlashes = path.replace(/\\/g, "/");
  const absolute = withSlashes.startsWith("/") || /^[A-Za-z]:\//.test(withSlashes);
  const parts: string[] = [];
  for (const part of withSlashes.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts.at(-1) !== "..") parts.pop();
      else if (!absolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  if (!absolute) return joined;
  return /^[A-Za-z]:\//.test(withSlashes) ? joined : `/${joined}`;
}

function resolveRelative(fromFile: string, specifier: string): string {
  if (!specifier.startsWith(".")) return normalizePath(specifier);
  const slash = fromFile.lastIndexOf("/");
  const dir = slash >= 0 ? fromFile.slice(0, slash) : "";
  return normalizePath(dir === "" ? specifier : `${dir}/${specifier}`);
}

/** 解析静态 import / export-from 与动态 import() 的局部路径。 */
export function parseImports(source: string, fromFile: string): readonly string[] {
  const found = new Set<string>();
  const pattern = /(?:import|export)\s+(?:[\s\S]*?\s+from\s*)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1] ?? match[2];
    if (specifier === undefined || !specifier.startsWith(".")) continue;
    found.add(resolveRelative(normalizePath(fromFile), specifier));
  }
  return [...found].sort();
}

/** 解析无扩展名相对导入（TS/JS 常见写法）；读不到视为宿主模块。 */
function resolveLocal(read: FileReader, specifier: string): string | undefined {
  const candidates = [
    specifier,
    `${specifier}.ts`,
    `${specifier}.tsx`,
    `${specifier}.js`,
    `${specifier}.mjs`,
    `${specifier}/index.ts`,
  ];
  for (const candidate of candidates) {
    if (read(candidate) !== undefined) return normalizePath(candidate);
  }
  return undefined;
}

/** 从入口出发读取文件、解析静态依赖，构造传递闭包图（读不到的依赖视为宿主模块）。 */
export function buildImportGraph(entries: readonly string[], read: FileReader): ImportGraph {
  const edges = new Map<string, string[]>();
  const visited = new Set<string>();
  const queue = entries.map(normalizePath);
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const content = read(current);
    const imports = typeof content === "string" ? parseImports(content, current) : [];
    const resolved = imports
      .map((item) => resolveLocal(read, item))
      .filter((item): item is string => item !== undefined);
    edges.set(current, resolved);
    for (const item of resolved) {
      if (!visited.has(item)) queue.push(item);
    }
  }
  return {
    nodes: [...visited].sort(),
    edges: Object.fromEntries([...edges].map(([key, value]) => [key, [...value].sort()])),
  };
}

/** 简单环检测：返回规范化后的环节点序列；自环与多节点环均可观察。 */
export function detectCycles(graph: ImportGraph): readonly (readonly string[])[] {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (node: string): void => {
    const status = state.get(node) ?? 0;
    if (status === 1) {
      const start = stack.indexOf(node);
      if (start >= 0) cycles.push([...stack.slice(start), node]);
      return;
    }
    if (status === 2) return;
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.edges[node] ?? []) visit(next);
    stack.pop();
    state.set(node, 2);
  };
  for (const node of graph.nodes) visit(node);
  return cycles.map((cycle) => Object.freeze(cycle));
}

/** 入口的完整传递闭包（含入口自身），已排序去重。 */
export function closureOf(graph: ImportGraph, entry: string): readonly string[] {
  const seen = new Set<string>();
  const queue = [normalizePath(entry)];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of graph.edges[current] ?? []) queue.push(next);
  }
  return [...seen].sort();
}

/** 闭包 digest：仅由闭包内每个文件的当前签名决定。 */
export function closureDigest(
  graph: ImportGraph,
  entry: string,
  signatures: ReadonlyMap<string, string>
): string {
  const parts = closureOf(graph, entry).map(
    (file) => `${file}\u0000${signatures.get(file) ?? digestText(file)}`
  );
  return digestText(parts.join("\u0001"));
}

const EMPTY_GRAPH: ImportGraph = { nodes: [], edges: {} };

/**
 * accepted/declined 不动点：变更从模块出发沿反向 import 边传播，遇到 accept 边界即停；
 * 没有边界的模块持续向上传播至根。共享同一变更模块的入口归入同一连通单元（共同 apply）。
 */
export function analyzeGraph(
  graph: ImportGraph,
  changed: readonly string[],
  entries: readonly string[],
  accepts: readonly string[]
): GraphAnalysis {
  const acceptedBoundaries = new Set(accepts.map(normalizePath));
  const importers = new Map<string, string[]>();
  for (const [file, imports] of Object.entries(graph.edges)) {
    for (const imported of imports) {
      const list = importers.get(imported) ?? [];
      list.push(file);
      importers.set(imported, list);
    }
  }

  const declined = new Set<string>();
  const accepted = new Set<string>();
  const queue = changed.map(normalizePath);
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (declined.has(current) || accepted.has(current)) continue;
    if (acceptedBoundaries.has(current)) {
      accepted.add(current);
      continue;
    }
    declined.add(current);
    for (const importer of importers.get(current) ?? []) {
      if (!declined.has(importer) && !accepted.has(importer)) queue.push(importer);
    }
  }

  const closures = new Map<string, Set<string>>(
    entries.map((entry) => [normalizePath(entry), new Set(closureOf(graph, entry))])
  );
  const parent = new Map<string, string>();
  const find = (value: string): string => {
    let root = value;
    while (parent.get(root) !== undefined) root = parent.get(root)!;
    while (parent.get(value) !== undefined && parent.get(value) !== root) {
      const next = parent.get(value)!;
      parent.set(value, root);
      value = next;
    }
    return root;
  };
  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(b, a);
  };
  for (const [left, leftClosure] of closures) {
    for (const [right, rightClosure] of closures) {
      if (left === right) continue;
      const shared = [...leftClosure].some((file) => declined.has(file) && rightClosure.has(file));
      if (shared) union(left, right);
    }
  }
  const groups = new Map<string, string[]>();
  for (const entry of closures.keys()) {
    if (![...closures.get(entry)!].some((file) => declined.has(file))) continue;
    const root = find(entry);
    groups.set(root, [...(groups.get(root) ?? []), entry]);
  }
  return {
    accepted: [...accepted].sort(),
    declined: [...declined].sort(),
    partitions: [...groups.values()].map((group) => [...group].sort()),
    cycles: detectCycles(graph),
  };
}
