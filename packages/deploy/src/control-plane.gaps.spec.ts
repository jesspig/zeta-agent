import { expect, test } from "bun:test";
import { startDaemon } from "./daemon";
import { createMemorySessionControl, RPC_ERROR_CODES, type RpcRuntime } from "./rpc";

const TEST_TOKEN = "adqoxqzl-dmeyvfwrmqh-iufbd-6g4sobkxd2rhtpgg";

function runtime(): RpcRuntime {
  return {
    protocol: {
      session: { id: "control-session", messages: () => [], reset: () => {} },
      control: {
        dispatch: async (frame) => ({ type: "control.result", ok: true, action: frame.action }),
      },
      event: { subscribe: () => () => {} },
      dispatch: async (frame) => ({ type: "control.result", ok: true, action: frame.action }),
    },
    probes: { readiness: () => true, liveness: () => true, configDigest: () => "control-digest" },
    session: createMemorySessionControl(),
  };
}

const body = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "readiness" });

test("HTTP 控制面：非 POST /rpc 显式 404，不误入鉴权或 dispatcher", async () => {
  const daemon = startDaemon({
    token: TEST_TOKEN,
    config: { target: "linux-x64", port: 0 },
    runtime: runtime(),
    port: 0,
    ipcPort: 0,
    allowPlainLoopback: true,
  });
  try {
    const get = await fetch(`${daemon.url}/rpc`);
    expect(get.status).toBe(404);
    expect(await get.text()).toBe("NOT_FOUND");
    const put = await fetch(`${daemon.url}/rpc`, {
      method: "PUT",
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
      body,
    });
    expect(put.status).toBe(404);
    const post = await fetch(`${daemon.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_TOKEN}` },
      body,
    });
    expect(post.status).toBe(200);
  } finally {
    await daemon.stop();
  }
});

test("HTTP 代次栅栏：STALE_GENERATION 的 code 与 message 均为契约常量", async () => {
  const daemon = startDaemon({
    token: TEST_TOKEN,
    config: { target: "linux-x64", port: 0 },
    runtime: runtime(),
    port: 0,
    ipcPort: 0,
    allowPlainLoopback: true,
  });
  try {
    const reply = await fetch(`${daemon.url}/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_TOKEN}`,
        "x-zeta-generation": String(daemon.generation + 1),
      },
      body,
    });
    expect(reply.status).toBe(409);
    expect(await reply.json()).toEqual({
      jsonrpc: "2.0",
      id: 0,
      error: { code: RPC_ERROR_CODES.STALE_GENERATION, message: "STALE_GENERATION" },
    });
  } finally {
    await daemon.stop();
  }
});

test("HTTP 鉴权：x-zeta-token 备用头与 Bearer 等价，缺头仍 401", async () => {
  const daemon = startDaemon({
    token: TEST_TOKEN,
    config: { target: "linux-x64", port: 0 },
    runtime: runtime(),
    port: 0,
    ipcPort: 0,
    allowPlainLoopback: true,
  });
  try {
    const byHeader = await fetch(`${daemon.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-zeta-token": TEST_TOKEN },
      body,
    });
    expect(byHeader.status).toBe(200);
    const byHeaderReply = (await byHeader.json()) as { result?: unknown };
    expect(byHeaderReply.result).toBe(true);

    const byDigest = await fetch(`${daemon.url}/digest`, {
      headers: { "x-zeta-token": TEST_TOKEN },
    });
    expect(byDigest.status).toBe(200);

    const missing = await fetch(`${daemon.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-zeta-token": "wrong-token" },
      body,
    });
    expect(missing.status).toBe(401);
  } finally {
    await daemon.stop();
  }
});
