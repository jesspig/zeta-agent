import type { Disposer } from "./types";

/** 可观察的 teardown 状态：只接受能直接比对的基本值，不接受自证布尔。 */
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
    // 真实定时器：teardown 可能异步结算，轮询期间不伪造时钟或注入假事件。
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** 只读观察：反复采样真实状态直到 matched 或超时，不抛错，用于诊断与负例。 */
export async function observeQuiescence(
  probe: () => Snapshot,
  expected: Snapshot,
  options: PollOptions = {}
): Promise<QuiescenceReport> {
  const observed = await poll(probe, (snapshot) => mismatch(expected, snapshot), options);
  return { ...observed, settled: observed.pending.length === 0, expected };
}

/** 等待真实资源进入显式声明的静止终态；未静止则抛出可核查的差异。 */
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

/**
 * 对比 teardown 前后的真实可观察值；残留（监听器未退订、连接未关、在途未归零）即抛错。
 * before 是实际捕获的快照，after 是真实重新采样函数，keys 明确声明必须归零/复原的字段。
 */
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
  /** 包装后的 disposer：调用一次即执行真实 teardown 并记录调用与错误。 */
  readonly wrapped: D;
  readonly calls: number;
  readonly errors: readonly unknown[];
  /** 断言底层 disposer 恰好执行一次；零调用或重复调用都是缺陷。 */
  assertOnce(): void;
  /** 只调用一次并校验调用次数，返回本次抛出的错误（无错则为 undefined）。 */
  invokeOnce(): unknown;
}

/** 观察真实 disposer 的调用次数与错误；不替换、不模拟底层资源，便于和上面两项组合。 */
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
