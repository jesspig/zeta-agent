export const DURABLE_UNKNOWN_VOCABULARY = {
  unknown: "unknown",
  sessionUnknown: "unknown-outcome",
  delivery: "at-least-once",
  adapter: "idempotent adapter",
  reconciliation: "unknown 对账",
  forbiddenClaim: "exactly-once",
} as const;

export function describeUnknownOutcome(prefix: string): string {
  return (
    `${prefix}：${DURABLE_UNKNOWN_VOCABULARY.unknown}；` +
    `${DURABLE_UNKNOWN_VOCABULARY.delivery} + ${DURABLE_UNKNOWN_VOCABULARY.adapter} + ` +
    `${DURABLE_UNKNOWN_VOCABULARY.reconciliation}；` +
    `不承诺 ${DURABLE_UNKNOWN_VOCABULARY.forbiddenClaim}`
  );
}
