import { SessionStoreError, type CasSessionLease, type SessionStoreOptions } from "./store";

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
