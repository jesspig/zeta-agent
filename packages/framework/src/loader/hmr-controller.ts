import { watch as fsWatch, type FSWatcher } from "node:fs";
import {
  analyzeGraph,
  buildImportGraph,
  closureDigest,
  closureOf,
  digestText,
  normalizePath,
} from "./hmr-graph";
import { createHmrQueue, snapshotAndBackup } from "./hmr-queue";
import type {
  BuildArtifact,
  FileSignature,
  GraphAnalysis,
  HmrController,
  HmrControllerOptions,
  HmrDetailEntry,
  HmrResult,
  HmrState,
  HmrUnit,
  ImportGraph,
  SkipReason,
  UnitInstance,
} from "./hmr-types";

const EMPTY_ANALYSIS: GraphAnalysis = Object.freeze({
  accepted: [],
  declined: [],
  partitions: [],
  cycles: [],
});

function pathMatches(candidate: string, changed: string): boolean {
  return candidate === changed || candidate.endsWith(`/${changed}`) || changed.endsWith(`/${candidate}`);
}

/** 完整 HMR 事务：每次重建 import graph → 输入闭包 digest → 连通 unit → 快照 → build/evaluate → 同 fiber apply。 */
export function createHmrController(options: HmrControllerOptions): HmrController {
  const seen = new Set<string>();
  for (const unit of options.units) {
    if (seen.has(unit.id)) throw new Error("DUPLICATE_HMR_UNIT");
    seen.add(unit.id);
  }

  let graph = buildImportGraph(options.units.map((unit) => unit.entry), options.readFile);
  const critical = new Set(options.critical ?? []);
  const states = new Map<string, HmrState>();
  const failedUnits = new Set<string>();
  /** 失败单元的未交付变更根：重试必须围绕这些根，不因无关文件反复触发。 */
  const retainedRoots = new Map<string, Set<string>>();
  const errors: unknown[] = [];
  const dirty = new Set<string>();
  const queue = createHmrQueue();
  const pendingSignatures = new Map<string, string>();
  let fsWatcher: FSWatcher | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let lastAnalysis: GraphAnalysis = EMPTY_ANALYSIS;
  let closed = false;

  const markDirty = (files: readonly string[]): void => {
    if (closed) return;
    for (const file of files) dirty.add(normalizePath(file));
  };

  const recordError = (error: unknown): void => {
    errors.push(error);
    options.onError?.(error);
  };

  async function transaction(): Promise<HmrResult> {
    // 每次事务重建 graph：新增/删除 import 与环都基于当前文件内容，而非创建时的快照。
    graph = buildImportGraph(
      options.units.map((unit) => unit.entry),
      options.readFile
    );
    const newChanges = [...dirty];
    dirty.clear();
    const signed = new Map(pendingSignatures);
    pendingSignatures.clear();

    const result: {
      settled: string[];
      reused: string[];
      aborted: string[];
      skipped: string[];
      retried: string[];
      detail: {
        settled: HmrDetailEntry[];
        reused: HmrDetailEntry[];
        aborted: HmrDetailEntry[];
        skipped: HmrDetailEntry[];
      };
    } = {
      settled: [],
      reused: [],
      aborted: [],
      skipped: [],
      retried: [],
      detail: { settled: [], reused: [], aborted: [], skipped: [] },
    };
    const signatureCache = new Map<string, string>();
    const signatureOf = (file: string): string => {
      const cached = signatureCache.get(file);
      if (cached !== undefined) return cached;
      const content = options.readFile(file);
      const value = content === undefined ? digestText(file) : digestText(content);
      signatureCache.set(file, value);
      return value;
    };

    const tampered = new Set<string>();
    const tamperedUnits = new Set<string>();
    for (const [path, digest] of signed) {
      if (signatureOf(path) !== digest) {
        tampered.add(path);
        const matched = options.units.find((unit) => pathMatches(unit.entry, path));
        const id = matched?.id;
        if (id !== undefined && matched !== undefined && !tamperedUnits.has(id)) {
          tamperedUnits.add(id);
          const roots = closureOf(graph, matched.entry).filter((file) =>
            [...newChanges, ...tampered].some((path) => pathMatches(file, path))
          );
          retainedRoots.set(id, new Set(roots.length > 0 ? roots : [normalizePath(matched.entry)]));
          result.aborted.push(id);
          result.detail.aborted.push({
            id,
            reason: "signature-mismatch",
            error: new Error(`SIGNATURE_MISMATCH: ${path}`),
          });
        }
      }
    }

    const changedPaths = new Set([...newChanges, ...tampered]);
    if (changedPaths.size === 0) {
      // 无新文件时只重试此前失败且仍有未交付变更根的单元；不是任意 flush 都重试。
      for (const roots of retainedRoots.values()) for (const root of roots) changedPaths.add(root);
    }
    if (changedPaths.size === 0) return result;
    const hasNewChanges = newChanges.length > 0 || tampered.size > 0;
    const retain = (id: string, entry: string): void => {
      const roots = closureOf(graph, entry).filter((file) =>
        [...changedPaths].some((path) => pathMatches(file, path))
      );
      retainedRoots.set(id, new Set(roots.length > 0 ? roots : [normalizePath(entry)]));
    };
    const clearRetained = (id: string): void => {
      retainedRoots.delete(id);
    };

    lastAnalysis = analyzeGraph(
      graph,
      [...changedPaths],
      options.units.map((unit) => unit.entry),
      options.units.flatMap((unit) => [unit.entry, ...(unit.accepts ?? [])])
    );

    const partitionOfEntry = new Map<string, string>();
    lastAnalysis.partitions.forEach((group, index) => {
      for (const entry of group) partitionOfEntry.set(normalizePath(entry), `group:${index}`);
    });
    const partitionOf = (unit: HmrUnit): string =>
      partitionOfEntry.get(normalizePath(unit.entry)) ?? `solo:${unit.id}`;
    const members = new Map<string, string[]>();
    const targets: Array<{ unit: HmrUnit; retry: boolean; digest: string; partition: string }> = [];
    for (const unit of options.units) {
      if (tamperedUnits.has(unit.id)) continue;
      const closure = closureOf(graph, unit.entry);
      // 有新的变更时只看新 root；无新变更时只回放该失败单元自己的未交付 root。
      const retained = retainedRoots.get(unit.id);
      const stale = hasNewChanges
        ? closure.some((file) => [...changedPaths].some((path) => pathMatches(file, path))) ||
          (retained !== undefined &&
            [...retained].some((root) => [...changedPaths].some((path) => pathMatches(root, path))))
        : (retained?.size ?? 0) > 0;
      if (!stale) continue;
      const retry = failedUnits.has(unit.id);
      const digest = closureDigest(graph, unit.entry, {
        get: (file) => signatureCache.get(file) ?? signatureOf(file),
      } as ReadonlyMap<string, string>);
      const previous = states.get(unit.id);
      if (!retry && previous?.status === "ACTIVE" && previous.digest === digest) {
        result.reused.push(unit.id);
        result.detail.reused.push({ id: unit.id });
        continue;
      }
      const partition = partitionOf(unit);
      members.set(partition, [...(members.get(partition) ?? []), unit.id]);
      targets.push({ unit, retry, digest, partition });
    }

    const { backup } = snapshotAndBackup(
      targets.map((target) => target.unit),
      states
    );
    const candidates: Array<{
      unit: HmrUnit;
      state: HmrState;
      retry: boolean;
      previous: HmrState | undefined;
      partition: string;
    }> = [];
    const abortedIds: string[] = [];
    const skippedIds: string[] = [];
    const rolledBackIds = new Set<string>();
    const failedPartitions = new Set<string>();

    const abort = (id: string, error: unknown): void => {
      if (abortedIds.includes(id)) return;
      abortedIds.push(id);
      result.detail.aborted.push({ id, error });
    };
    const rollBackPartition = (partition: string, origin: string, error: unknown): void => {
      failedPartitions.add(partition);
      for (const id of members.get(partition) ?? []) {
        if (id === origin || abortedIds.includes(id) || rolledBackIds.has(id)) continue;
        rolledBackIds.add(id);
        abortedIds.push(id);
        result.detail.aborted.push({ id, error: new Error(`PARTITION_ROLLBACK: ${partition}`) });
      }
    };

    for (const { unit, retry, digest, partition } of targets) {
      const reason = options.classify?.(unit, [...changedPaths]);
      if (reason !== undefined) {
        result.skipped.push(unit.id);
        skippedIds.push(unit.id);
        result.detail.skipped.push({ id: unit.id, reason });
        continue;
      }
      const version = (states.get(unit.id)?.revision ?? 0) + 1;
      try {
        const artifact = await options.build(unit, version, digest);
        const instance = await options.evaluate(artifact);
        candidates.push({
          unit,
          retry,
          previous: states.get(unit.id),
          partition,
          state: { unit, revision: version, digest, artifact, instance, status: "ACTIVE" },
        });
      } catch (error) {
        abort(unit.id, error);
        rollBackPartition(partition, unit.id, error);
        retain(unit.id, unit.entry);
      }
    }

    const restoreIds = [...abortedIds, ...skippedIds, ...rolledBackIds, ...tamperedUnits];
    backup.restore([...new Set(restoreIds)]);
    for (const id of [...abortedIds, ...rolledBackIds, ...tamperedUnits]) failedUnits.add(id);
    for (const id of skippedIds) {
      failedUnits.delete(id);
      clearRetained(id);
    }

    const settled: typeof candidates = [];
    for (const candidate of candidates) {
      const { unit, state, retry, previous, partition } = candidate;
      if (failedPartitions.has(partition)) continue;
      const replace = (): void => {
        if (
          options.registry === undefined ||
          options.componentOf === undefined ||
          options.replacementOf === undefined
        ) {
          return;
        }
        options.registry.replace(
          options.componentOf(unit) as never,
          options.replacementOf(unit, state.instance) as never
        );
      };
      try {
        if (critical.has(unit.id) && options.shadowApply !== undefined) {
          await options.shadowApply(unit, state.instance);
        }
        replace();
        await options.apply(unit, state.instance, replace);
        states.set(unit.id, state);
        failedUnits.delete(unit.id);
        clearRetained(unit.id);
        settled.push(candidate);
      } catch (error) {
        // apply 失败留 FAILED 可观察；同连通分区已提交的其他 unit 一起回退旧 artifact。
        failedPartitions.add(partition);
        for (const applied of [...settled].reverse()) {
          if (applied.partition !== partition) continue;
          try {
            await options.compensate?.(applied.unit, applied.previous);
          } catch {
            // 补偿失败不覆盖原始 apply 错误。
          }
          backup.restore([applied.unit.id]);
        }
        for (let index = settled.length - 1; index >= 0; index -= 1) {
          if (settled[index]!.partition === partition) settled.splice(index, 1);
        }
        if (critical.has(unit.id)) {
          try {
            await options.compensate?.(unit, previous);
          } catch {
            // 同上。
          }
        }
        states.set(unit.id, { ...state, status: "FAILED", error });
        failedUnits.add(unit.id);
        retain(unit.id, unit.entry);
        rollBackPartition(partition, unit.id, error);
      }
    }

    result.aborted = [...new Set([...abortedIds, ...tamperedUnits])];
    result.settled = settled.map((item) => item.unit.id);
    result.detail.settled = settled.map((item) => ({ id: item.unit.id }));
    result.retried = settled.filter((item) => item.retry).map((item) => item.unit.id);
    return result;
  }

  function flush(): Promise<HmrResult> {
    if (closed) return Promise.reject(new Error("HMR_CLOSED"));
    return queue.run(transaction);
  }

  function scheduleFlush(): void {
    if (closed) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      if (closed) return;
      void flush().catch(recordError);
    }, options.debounceMs ?? 100);
  }

  const notifyFile = (file: string): void => {
    if (closed || typeof file !== "string") return;
    markDirty([file]);
    scheduleFlush();
  };

  if (options.auto === true) {
    fsWatcher = fsWatch(options.root, (_event, filename) => notifyFile(filename as string));
  }

  return {
    root: options.root,
    strategy: "closure-digest-connected-unit",
    markDirty,
    markDirtySigned(signatures) {
      if (closed) return;
      for (const signature of signatures) {
        const path = normalizePath(signature.path);
        pendingSignatures.set(path, signature.digest);
        dirty.add(path);
      }
    },
    notifyFile,
    flush,
    ready: async () => {
      await queue.ready();
    },
    failed: () => [...failedUnits].sort(),
    errors: () => [...errors],
    stateOf: (id) => states.get(id),
    revisionOf: (id) => states.get(id)?.revision ?? 0,
    analysis: () => lastAnalysis,
    graph: () => graph,
    get closed() {
      return closed;
    },
    close: () => {
      closed = true;
      if (debounce) clearTimeout(debounce);
      debounce = null;
      fsWatcher?.close();
      fsWatcher = null;
    },
  };
}
