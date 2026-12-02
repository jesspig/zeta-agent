import { createSocketAuditSink, verifyAuditChain, type AuditRecord, type SocketAuditSink } from "@zeta-agent/security";
import { stableHash } from "./egress";
import type { AgentContext } from "./context";
import type { AuditFinalization } from "./types.agent";
import type { Receipt } from "../plugins/effects/durable";

/** 审计连接由 agent 独占：仅注入时写记录，输出排空后才关闭且只关一次。 */
export function setupAudit(ctx: AgentContext): void {
  const { options } = ctx;
  if (ctx.auditTransport === "socket" && (typeof ctx.auditEndpoint !== "string" || ctx.auditEndpoint.length === 0)) {
    throw new Error("AUDIT_ENDPOINT_REQUIRED");
  }
  const socketSink: SocketAuditSink | undefined =
    ctx.auditTransport === "socket" && options.auditSink === undefined
      ? createSocketAuditSink({
          endpoint: ctx.auditEndpoint!,
          ...(options.auditToken === undefined ? {} : { token: options.auditToken }),
        })
      : undefined;
  if (socketSink !== undefined) void socketSink.ready().catch(() => {});
  ctx.socketSink = socketSink;
  ctx.auditSink = options.auditSink ?? socketSink;
  ctx.closeAuditSink = async (): Promise<void> => {
    if (ctx.auditClosed) return;
    ctx.auditClosed = true;
    if (socketSink !== undefined) await socketSink.close();
    const injected = ctx.auditSink as ({ close?: () => void | Promise<void> } | undefined);
    if (injected !== undefined && typeof injected.close === "function" && injected !== socketSink) {
      await injected.close();
    }
  };
  /** egress 拒绝等未进入 durableEffects 的失败回执，供调用方观测。 */
  ctx.failedEmissionReceipts = [] as Receipt[];
  ctx.recordAudit = (
    toolName: string,
    argsDigest: string,
    decision: string,
    resultDigest: string,
    causalId: string
  ): void => {
    const sink = ctx.auditSink;
    if (sink === undefined) return;
    const record: AuditRecord = {
      ts: Date.now(),
      actor: ctx.tenantScope?.principal.userId ?? "agent",
      tenant: ctx.tenantScope?.principal.spaceId ?? "default",
      pluginId: "facade",
      toolName,
      argsDigest,
      decision,
      resultDigest,
      causalId,
    };
    sink.append(record);
  };
  ctx.localFinalization = (revision: number): AuditFinalization => {
    if (ctx.auditSink === undefined) {
      return { configured: false, finalized: "not-configured", entries: 0, verified: false };
    }
    const finalized = ctx.auditSink.finalized(revision);
    const entries = ctx.auditSink.entries;
    return { configured: true, finalized, entries: entries.length, verified: verifyAuditChain(entries, stableHash) };
  };
}
