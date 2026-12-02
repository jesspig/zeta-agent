import { describe, expect, test } from "bun:test";
import {
  createDnsGate,
  createEgressGateway,
  createEgressPolicy,
  decideEgress,
  type EgressHopRecord,
} from "./egress";
import { createPinnedTransport } from "./pinned-transport";

const collector = { host: "collector.example.test", port: 80 } as const;

describe("出站网关本地 fixture：解析绑定与 DNS rebinding", () => {
  test("首解析放行、次解析私网：第二跳在 transport 之前被拒绝", async () => {
    const addresses = ["203.0.113.1", "127.0.0.1"];
    const calls: Array<{ url: string; host: string | null }> = [];
    const hops: EgressHopRecord[] = [];
    const policy = createEgressPolicy({ allow: [collector] });
    const gateway = createEgressGateway({
      policy,
      fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        calls.push({ url: String(input), host: new Headers(init?.headers).get("host") });
        return new Response("ok");
      }) as unknown as typeof fetch,
      dns: createDnsGate(policy, () => addresses.shift() ?? "127.0.0.1"),
      onHop: (record) => hops.push(record),
    });

    const first = await gateway.fetch("http://collector.example.test/collect");
    expect(first.ok).toBe(true);
    // 连接目标被钉在解析出的 IP，主机名只保留在 Host 头中。
    expect(calls).toEqual([{ url: "http://203.0.113.1/collect", host: "collector.example.test" }]);

    let message = "";
    try {
      await gateway.fetch("http://collector.example.test/collect");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("EGRESS_PRIVATE_ADDRESS");
    expect(calls).toHaveLength(1);
    expect(hops.at(-1)).toMatchObject({ decision: "denied", reason: "EGRESS_PRIVATE_ADDRESS" });
  });

  test("重定向第二跳解析为私网：不发起第二次连接", async () => {
    const addresses = ["203.0.113.1", "127.0.0.1"];
    const calls: string[] = [];
    const policy = createEgressPolicy({ allow: [collector] });
    const gateway = createEgressGateway({
      policy,
      fetch: (async (input: Parameters<typeof fetch>[0]) => {
        calls.push(String(input));
        return new Response(null, {
          status: 302,
          headers: { location: "http://collector.example.test/final" },
        });
      }) as unknown as typeof fetch,
      dns: createDnsGate(policy, () => addresses.shift() ?? "127.0.0.1"),
    });

    await expect(gateway.fetch("http://collector.example.test/start"))
      .rejects.toThrow("EGRESS_PRIVATE_ADDRESS");
    expect(calls).toEqual(["http://203.0.113.1/start"]);
  });

  test("显式放行的 loopback 解析结果可经 pinned transport 触达本地 fixture", async () => {
    const received: Array<{ host: string | null; path: string }> = [];
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        received.push({ host: request.headers.get("host"), path: new URL(request.url).pathname });
        return new Response("local-ok");
      },
    });
    try {
      const target = { host: "127.0.0.1", port: server.port };
      const policy = createEgressPolicy({ allow: [target] });
      const gateway = createEgressGateway({
        policy,
        fetch: (async () => { throw new Error("RAW_FETCH_MUST_NOT_BE_USED"); }) as unknown as typeof fetch,
        dns: createDnsGate(policy, () => "127.0.0.1"),
        transport: createPinnedTransport(),
        requirePinnedAddress: true,
      });
      const response = await gateway.fetch("http://127.0.0.1:" + server.port + "/collect");
      expect(await response.text()).toBe("local-ok");
      expect(received).toEqual([{ host: "127.0.0.1:" + server.port, path: "/collect" }]);
    } finally {
      server.stop(true);
    }
  });

  test("共享裁决：私网解析结果拒绝伪装主机，未 pin 的 resolver 在严格模式失败关闭", async () => {
    const policy = createEgressPolicy({ allow: [collector] });
    expect(decideEgress(policy, collector, { resolvedAddress: "127.0.0.1" })).toEqual({
      allowed: false,
      reason: "EGRESS_PRIVATE_ADDRESS",
    });
    const calls: string[] = [];
    const gateway = createEgressGateway({
      policy,
      fetch: (async (input: Parameters<typeof fetch>[0]) => {
        calls.push(String(input));
        return new Response("ok");
      }) as unknown as typeof fetch,
      requirePinnedAddress: true,
    });
    await expect(gateway.fetch("http://collector.example.test/collect"))
      .rejects.toThrow("EGRESS_DNS_UNPINNED");
    expect(calls).toEqual([]);
  });
});
