import { SessionStoreError, type CasSessionLease, type SessionStoreOptions } from "./store";

/**
 * 租约切点故障注入：jsonl 与 sqlite 两个 store 共享同一失败语义。
 * 切点抛错时释放已持有的租约，并归一化为可重试错误。
 */
export async function acquireWithFaultInjection(
  acquire: () => Promise<CasSessionLease>,
  release: () => void,
  faults: SessionStoreOptions["faults"],
): Promise<CasSessionLease> {
  const lease = await acquire();
  try {
    await faults?.afterLeaseAcquire?.(lease);
  } catch (error) {
    release();
    throw new SessionStoreError("SESSION_RETRYABLE", `租约切点失败：${String(error)}`);
  }
  return lease;
}
