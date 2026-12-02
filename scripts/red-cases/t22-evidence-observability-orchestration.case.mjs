/**
 * RED-16（T-22，本地 fixture，不访问外网）：
 * RED-16（T-22，本地 fixture，不访问外网）：OTLP/HTTP 真实 wire 可达；研究轨已删除，不再由本 case 承载。
 */
import { anchor } from "./common.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const failures = [];
const evidence = [];

function fail(message) {
  failures.push(message);
}

async function probeOtlpWire() {
  let resolveCaptured;
  const captured = new Promise((resolve) => {
    resolveCaptured = resolve;
  });
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      resolveCaptured({
        method: request.method,
        path: new URL(request.url).pathname,
        contentType: request.headers.get("content-type"),
        body: await request.text(),
      });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  try {
    const { createOtlpHttpExporter } = await import(
      "../../packages/components/observability/src/index.ts"
    );
    const exporter = createOtlpHttpExporter({ endpoint: `http://127.0.0.1:${server.port}/v1/logs` });
    exporter.export({ fiberUid: "red16", runId: "red16", level: "info", message: "RED16_WIRE_OK" });
    const wire = await captured;
    if (wire.method !== "POST" || wire.path !== "/v1/logs") {
      fail(`otlp-wire method/path=${wire.method}:${wire.path}`);
      return;
    }
    if (wire.contentType !== "application/json") fail(`otlp-wire content-type=${wire.contentType}`);
    const payload = JSON.parse(wire.body);
    const record = payload.resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords?.[0];
    if (record?.body?.stringValue !== "RED16_WIRE_OK") {
      fail(`otlp-wire body=${JSON.stringify(record)}`);
      return;
    }
    evidence.push(`otlp-wire ${wire.method} ${wire.path} bytes=${wire.body.length}`);
  } finally {
    server.stop(true);
  }
}

async function probe() {
  await probeOtlpWire();
  return {
    green: failures.length === 0,
    actual: failures.length === 0 ? "OTLP 真实 wire 通过" : failures,
    reason: failures.length === 0 ? "T-22 无 seam、无内存丢失" : "存在 T-22 实现缺口",
    evidence: evidence.join(" | "),
  };
}

export default {
  id: "RED-16",
  expected: "green",
  title: "OTLP wire 真实可达，研究轨已删除",
  expectation: `${anchor("packages/components/observability/src/index.ts", "createOtlpHttpExporter")} OTLP 导出经真实 HTTP 到达；不再验证已删除的研究轨`,
  target: "T-22",
  probe,
};
