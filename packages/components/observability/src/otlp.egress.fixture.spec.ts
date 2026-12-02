import { describe, expect, test } from "bun:test";
import {
  createDnsGate,
  createEgressPolicy,
  createOutboundClient,
  egressRuleFromUrl,
  type EgressHopRecord,
} from "@zeta-agent/security";
import { createOtlpHttpExporter, createOtlpSpanExporter, type LogMessage, type OtlpSpan } from "./index";

const log: LogMessage = {
  fiberUid: "fiber-egress",
  runId: "run-egress",
  level: "info",
  message: "telemetry behind gateway",
};

interface Collected {
  readonly method: string;
  readonly path: string;
  readonly host: string | null;
}

async function fixture(): Promise<{
  url: string;
  collected: () => Collected[];
  dispose: () => void;
}> {
  const received: Collected[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      received.push({
        method: request.method,
        path: new URL(request.url).pathname,
        host: request.headers.get("host"),
      });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  return {
    url: "http://127.0.0.1:" + server.port,
    collected: () => [...received],
    dispose: () => server.stop(true),
  };
}

describe("OTLP 出口全部经 egress gateway（本地 fixture）", () => {
  test("无 allow 时日志与 span 出口被 gateway 拦截，fixture 零触达", async () => {
    const server = await fixture();
    const failures: string[] = [];
    try {
      const endpoint = server.url + "/v1/logs";
      const exporter = createOtlpHttpExporter({
        endpoint,
        egress: createEgressPolicy(),
        onAsyncFailure: (error) => failures.push(error.message),
      });
      const result = await exporter.export(log);
      expect(result.ok).toBe(false);
      expect(failures[0]).toContain("EGRESS_DENIED");
      expect(server.collected()).toEqual([]);

      const spanExporter = createOtlpSpanExporter({
        endpoint: server.url + "/v1/traces",
        egress: createEgressPolicy(),
      });
      const span: OtlpSpan = {
        traceId: "a".repeat(32),
        spanId: "1".repeat(16),
        name: "root",
        startTimeUnixNano: "1",
        endTimeUnixNano: "2",
      };
      expect((await spanExporter.export([span])).ok).toBe(false);
      expect(server.collected()).toEqual([]);
    } finally {
      server.dispose();
    }
  });

  test("放行 endpoint 时真实 POST 经 gateway 到达本地 fixture，逐跳审计可见", async () => {
    const server = await fixture();
    const hops: EgressHopRecord[] = [];
    try {
      const endpoint = server.url + "/v1/logs";
      const url = new URL(endpoint);
      const exporter = createOtlpHttpExporter({
        endpoint,
        egress: createEgressPolicy({ allow: [egressRuleFromUrl(endpoint)] }),
        onHop: (record) => hops.push(record),
      });
      expect((await exporter.export(log)).ok).toBe(true);
      expect(server.collected()).toEqual([{ method: "POST", path: "/v1/logs", host: url.host }]);
      expect(hops).toEqual([{ ts: expect.any(Number), hop: 0, host: url.hostname, port: Number(url.port), decision: "allowed" }]);
    } finally {
      server.dispose();
    }
  });

  test("显式注入 OutboundClient 时以其策略为准，裸 transport 不会绕过网关", async () => {
    const calls: string[] = [];
    const outbound = createOutboundClient({
      egress: createEgressPolicy(),
      fetch: (async (input: Parameters<typeof fetch>[0]) => {
        calls.push(String(input));
        return new Response("unexpected");
      }) as unknown as typeof fetch,
    });
    const exporter = createOtlpHttpExporter({
      endpoint: "https://otel.example.test/v1/logs",
      outbound,
      // 即使 exporter 自身放行了 endpoint，注入的 outbound 仍然拒绝。
      egress: createEgressPolicy({ allow: [{ host: "otel.example.test", port: 443 }] }),
    });
    expect((await exporter.export(log)).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test("遥测目标的解析结果变为私网时拒绝，底层 transport 不被调用", async () => {
    const calls: string[] = [];
    const endpoint = "https://otel.example.test/v1/logs";
    const policy = createEgressPolicy({ allow: [{ host: "otel.example.test", port: 443 }] });
    const exporter = createOtlpHttpExporter({
      endpoint,
      egress: policy,
      dns: createDnsGate(policy, () => "127.0.0.1"),
      fetchImpl: (async (input: Parameters<typeof fetch>[0]) => {
        calls.push(String(input));
        return new Response("unexpected");
      }) as unknown as typeof fetch,
    });
    const result = await exporter.export(log);
    expect(result.ok).toBe(false);
    const failure = result.ok === false ? result.error : undefined;
    expect(failure?.message).toBe("EGRESS_PRIVATE_ADDRESS");
    expect(calls).toEqual([]);
  });
});
