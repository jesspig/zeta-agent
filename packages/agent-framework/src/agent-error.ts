/** 统一重试延迟上限；其余错误模型未接线，已移除。 */
export const MAX_RETRY_DELAY_MS = 15 * 60 * 1000;

/** 无 provider code 时的统一运行错误码；与 facade 的 AGENT_RUN_FAILED 语义一致。 */
export const AGENT_RUN_FAILED = "AGENT_RUN_FAILED";
