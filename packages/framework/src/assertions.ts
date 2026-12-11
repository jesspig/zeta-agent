import type { Disposer } from "./types";

export type SnapshotValue = number | boolean | string | null | undefined;
export interface Snapshot {
  readonly [key: string]: SnapshotValue;
}

export interface PollOptions {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly now?: () => number;
}

export interface QuiescenceReport {
  readonly settled: boolean;
  readonly elapsedMs: number;
  readonly expected: Snapshot;
  readonly last: Snapshot;
  readonly pending: readonly string[];
  readonly samples: readonly Snapshot[];
}

const DEFAULT_TIMEOUT_MS = 1000;
const DEFAULT_INTERVAL_MS = 10;

function mismatch(expected: Snapshot, actual: Snapshot): string[] {
  return Object.keys(expected).filter((key) => actual[key] !== expected[key]);
}

function describe(diff: readonly string[], expected: Snapshot, actual: Snapshot): string {
  return diff.map((key) => `${key}: expected=${String(expected[key])} actual=${String(actual[key])}`).join(" | ");
}

async function poll(
  probe: () => Snapshot,
  isSettled: (snapshot: Snapshot) => string[],
  options: PollOptions
): Promise<{ last: Snapshot; pending: string[]; elapsedMs: number; samples: Snapshot[] }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const started = now();
  const samples: Snapshot[] = [];
  let last: Snapshot = {};
  let pending: string[] = [];
  for (;;) {
    last = probe();
    samples.push(last);
    pending = isSettled(last);
    if (pending.length === 0 || now() - started >= timeoutMs) {
      return { last, pending, elapsedMs: now() - started, samples };
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function observeQuiescence(
  probe: () => Snapshot,
  expected: Snapshot,
  options: PollOptions = {}
): Promise<QuiescenceReport> {
  const observed = await poll(probe, (snapshot) => mismatch(expected, snapshot), options);
  return { ...observed, settled: observed.pending.length === 0, expected };
}

export async function assertQuiescent(
  probe: () => Snapshot,
  expected: Snapshot,
  options: PollOptions = {}
): Promise<QuiescenceReport> {
  const report = await observeQuiescence(probe, expected, options);
  if (!report.settled) {
    throw new Error(
      `QUIESCENCE_TIMEOUT: ${describe(report.pending, report.expected, report.last)} (${report.elapsedMs}ms)`
    );
  }
  return report;
}

export async function assertNoResidue(
  before: Snapshot,
  after: () => Snapshot,
  keys: readonly string[],
  options: PollOptions = {}
): Promise<Snapshot> {
  const expectedValues: Record<string, SnapshotValue> = {};
  for (const key of keys) expectedValues[key] = before[key];
  const expected: Snapshot = expectedValues;
  const observed = await poll(after, (snapshot) => mismatch(expected, snapshot), options);
  if (observed.pending.length > 0) {
    throw new Error(
      `RESIDUE_DETECTED: ${describe(observed.pending, expected, observed.last)} (${observed.elapsedMs}ms)`
    );
  }
  return observed.last;
}

export interface DisposeObservation<D extends Disposer> {
  readonly wrapped: D;
  readonly calls: number;
  readonly errors: readonly unknown[];
  assertOnce(): void;
  invokeOnce(): unknown;
}

export function observeDispose<D extends Disposer>(dispose: D): DisposeObservation<D> {
  let calls = 0;
  const errors: unknown[] = [];
  const wrapped = (() => {
    calls += 1;
    try {
      return dispose();
    } catch (error) {
      errors.push(error);
      throw error;
    }
  }) as D;
  const assertOnce = (): void => {
    if (calls !== 1) throw new Error(`DISPOSE_CALL_COUNT: expected=1 actual=${calls}`);
    if (errors.length > 0) throw new Error(`DISPOSE_FAILED: ${String(errors[0])}`);
  };
  return {
    wrapped,
    get calls() {
      return calls;
    },
    errors,
    assertOnce,
    invokeOnce() {
      wrapped();
      assertOnce();
      return errors[0];
    },
  };
}
