import { expect, test } from "bun:test";
import { assertNoResidue, assertQuiescent, observeDispose } from "@zeta-agent/framework";
import { startDaemon } from "./daemon";
import { createMemorySessionControl, type RpcRuntime } from "./rpc";

const TEST_TOKEN = "teardown-placeholder-token-6w9x4z8q2b7n5v1p";

function runtime(): RpcRuntime {
  return {
    protocol: {
      session: { id: "teardown-session", messages: () => [], reset: () => {} },
      control: {
        dispatch: async (frame) => ({ type: "control.result", ok: true, action: frame.action }),
      },
      event: { subscribe: () => () => {} },
      dispatch: async (frame) => ({ type: "control.result", ok: true, action: frame.action }),
    },
    probes: { readiness: () => true, liveness: () => true, configDigest: () => "teardown-digest" },
    session: createMemorySessionControl(),
  };
}

async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(url);
    return true;
  } catch {
    return false;
  }
}

test("真实 daemon.stop：IPC 客户端归零、HTTP 监听释放、disposer 恰好一次", async () => {
  const daemon = startDaemon({
    token: TEST_TOKEN,
    config: { target: "linux-x64", port: 0 },
    runtime: runtime(),
    port: 0,
    ipcPort: 0,
    allowPlainLoopback: true,
  });
  expect(await reachable(daemon.url)).toBe(true);
  const baseline = { clients: daemon.clients };

  const client = await new Promise<{ send(message: unknown): void; close(): void }>((resolve, reject) => {
    void Bun.connect({
      hostname: "127.0.0.1",
      port: daemon.ipcPort,
      socket: {
        open(socket) {
          resolve({
            send(message) {
              socket.write(`${JSON.stringify(message)}
`);
            },
            close() {
              socket.end();
            },
          });
        },
        data() {},
        error(_socket, error) {
          reject(error);
        },
      },
    });
  });
  client.send({ kind: "hello", token: TEST_TOKEN, generation: daemon.generation });
  await assertQuiescent(() => ({ clients: daemon.clients }), { clients: 1 }, { timeoutMs: 1000 });
  client.close();
  await assertQuiescent(() => ({ clients: daemon.clients }), { clients: 0 }, { timeoutMs: 1000 });

  const stop = observeDispose(() => daemon.stop());
  await stop.wrapped();
  stop.assertOnce();

  await assertQuiescent(
    () => ({ clients: daemon.clients, inFlight: Number(daemon.health().inFlight) }),
    { clients: 0, inFlight: 0 },
    { timeoutMs: 1000 }
  );
  expect(await reachable(daemon.url)).toBe(false);
  const after = await assertNoResidue(baseline, () => ({ clients: daemon.clients }), ["clients"], { timeoutMs: 20 });
  expect(after.clients).toBe(0);
});
