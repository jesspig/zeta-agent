import type { CoeffectKey } from "@zeta-agent/cordis/types";

export interface QuotaCheck {
  readonly tool?: string;
  readonly tokens?: number;
  readonly qps?: number;
}

export interface QuotaReserve {
  readonly tool?: string;
  readonly tokens: number;
  readonly qps?: number;
}

export interface QuotaConfig {
  readonly tokens: number;
  readonly toolCosts?: Readonly<Record<string, number>>;
  readonly qps?: number;
  readonly clock?: () => number;
}

export interface QuotaService {
  readonly capacity: number;
  readonly qps?: number;
  check(request: string | QuotaCheck): boolean;
  reserve(request: number | QuotaReserve): boolean;
  remaining(): number;
  qpsRemaining(): number | undefined;
  release(tokens: number): void;
}

export const quotaKey: CoeffectKey<QuotaService> = Object.freeze({
  namespace: "@zeta-agent/capabilities",
  name: "quota",
  symbol: Symbol("@zeta-agent/capabilities:quota"),
});

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function normalizeReserve(request: number | QuotaReserve): QuotaReserve {
  return typeof request === "number" ? { tokens: request } : request;
}

function normalizeCheck(request: string | QuotaCheck): QuotaCheck {
  return typeof request === "string" ? { tool: request } : request;
}

export function createQuotaService(config: QuotaConfig): QuotaService {
  if (!isPositiveInteger(config.tokens)) throw new Error("QUOTA_INVALID_CAPACITY");
  if (config.qps !== undefined && !isPositiveInteger(config.qps)) throw new Error("QUOTA_INVALID_QPS");
  const toolCosts = config.toolCosts ?? {};
  const qpsLimit = config.qps;
  const clock = config.clock ?? Date.now;
  let used = 0;
  let window = Math.floor(clock() / 1000);
  let windowHits = 0;

  const rollWindow = (): void => {
    const now = Math.floor(clock() / 1000);
    if (now !== window) {
      window = now;
      windowHits = 0;
    }
  };

  const qpsAllows = (request: QuotaCheck | QuotaReserve): boolean => {
    if (qpsLimit === undefined) return true;
    rollWindow();
    const demand = request.qps ?? 1;
    return isPositiveInteger(demand) && windowHits + demand <= qpsLimit;
  };

  const costOf = (request: QuotaCheck | QuotaReserve): number => {
    if (request.tokens !== undefined) return request.tokens;
    const tool = request.tool;
    if (tool === undefined || tool.length === 0) return 0;
    return toolCosts[tool] ?? 1;
  };

  return {
    capacity: config.tokens,
    ...(qpsLimit === undefined ? {} : { qps: qpsLimit }),
    check(request) {
      const check = normalizeCheck(request);
      if (check.tool === "" || (check.tool === undefined && check.tokens === undefined)) return false;
      const cost = costOf(check);
      return isPositiveInteger(cost) && used + cost <= config.tokens && qpsAllows(check);
    },
    reserve(request) {
      const reserve = normalizeReserve(request);
      const cost = reserve.tokens;
      if (!isPositiveInteger(cost) || used + cost > config.tokens || !qpsAllows(reserve)) return false;
      used += cost;
      if (qpsLimit !== undefined) windowHits += reserve.qps ?? 1;
      return true;
    },
    remaining() {
      return config.tokens - used;
    },
    qpsRemaining() {
      if (qpsLimit === undefined) return undefined;
      rollWindow();
      return qpsLimit - windowHits;
    },
    release(tokens) {
      if (!isPositiveInteger(tokens)) return;
      used = Math.max(0, used - tokens);
    },
  };
}
