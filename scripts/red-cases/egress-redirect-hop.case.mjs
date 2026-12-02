import { createServer } from "node:http";
import {
  createEgressGateway,
  createEgressPolicy,
  decideEgress,
  resolveEgressTarget,
} from "../../packages/components/security/src/egress.ts";
import { anchor, green, red } from "./common.mjs";

const EVIDENCE =
  "packages/components/security/src/egress.ts（逐跳 checkHop / decideEgress 共享裁决 / DNS 绑定 / redirect:manual）";

export default {
  expected: "green",
  id: "RED-08-egress-redirect-hop",
  title: "30x 重定向必须逐跳重验 egress，跨 origin 不得携带凭证",
  expectation:
    `${anchor("packages/components/security/src/egress.ts", "decideEgress")} 与 ${anchor("packages/components/security/src/egress.ts", "createEgressGateway")} 共享同一裁决：本机 loopback 控制面允许明文首跳，未放行的跨 origin localhost 第二跳在 fetch 前被拒绝且不得继承凭据，夹具的 /denied 端点两轮均不得被触达`,
  target: "AC-11",
  async probe() {
    const hits = [];
    const server = createServer((request, response) => {
      hits.push({
        url: request.url ?? "",
        authorization: request.headers.authorization ?? null,
        apiKey: request.headers["x-api-key"] ?? null,
      });
      if (request.url === "/start") {
        response.writeHead(302, {
          location: `http://localhost:${server.address().port}/denied`,
        });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("reached-second-hop");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const policy = createEgressPolicy({ allow: [{ host: "127.0.0.1", port }] });
    const firstTarget = resolveEgressTarget(`http://127.0.0.1:${port}/start`);
    const secondTarget = resolveEgressTarget(`http://localhost:${port}/denied`);
    const firstDecision = decideEgress(policy, firstTarget, { scheme: "http:", carriesCredential: true });
    const redirectDecision = decideEgress(policy, secondTarget);
    const hops = [];
    const actual = {
      firstDecision,
      redirectDecision,
      hops: [],
      hits: [],
    };
    try {
      const gateway = createEgressGateway({
        policy,
        fetch: globalThis.fetch,
        onHop: (record) => hops.push(record),
      });

      // 场景一：本机 loopback 控制面允许明文首跳；跨 origin 的第二跳必须被逐跳拒绝且不继承凭据。
      let credentialError = "";
      let credentialStatus = 0;
      try {
        const response = await gateway.fetch(`http://127.0.0.1:${port}/start`, {
          method: "GET",
          headers: { authorization: "Bearer probe", "x-api-key": "probe-key" },
        });
        credentialStatus = response.status;
      } catch (caught) {
        credentialError = caught instanceof Error ? caught.message : String(caught);
      }
      const credentialDenied = hops.some(
        (record) => record.hop === 1 && record.decision === "denied" && record.reason === redirectDecision.reason
      );
      Object.assign(actual, {
        credentialError,
        credentialStatus,
        credentialDenied,
        secondHopAfterCredential: hits.filter((hit) => hit.url === "/denied").length,
      });

      // 场景二：首跳不携带凭据，必须真实验证 30x 的第二跳才被共享裁决拒绝。
      let redirectError = "";
      let redirectStatus = 0;
      try {
        const response = await gateway.fetch(`http://127.0.0.1:${port}/start`);
        redirectStatus = response.status;
      } catch (caught) {
        redirectError = caught instanceof Error ? caught.message : String(caught);
      }
      const redirectDenied = hops.some(
        (record) => record.hop === 1 && record.decision === "denied" && record.reason === redirectDecision.reason
      );
      Object.assign(actual, {
        redirectError,
        redirectStatus,
        redirectDenied,
        secondHopAfterRedirect: hits.filter((hit) => hit.url === "/denied").length,
      });
    } finally {
      await new Promise((resolve) => server.close(() => resolve()));
      Object.assign(actual, { hops, hits });
    }

    const ok =
      firstDecision.allowed === true &&
      hits.every((hit) => hit.authorization === null && hit.apiKey === null) === false &&
      redirectDecision.allowed === false &&
      redirectDecision.reason === "EGRESS_DENIED" &&
      actual.credentialError === redirectDecision.reason &&
      actual.credentialDenied === true &&
      actual.secondHopAfterCredential === 0 &&
      actual.redirectError === redirectDecision.reason &&
      actual.redirectDenied === true &&
      actual.secondHopAfterRedirect === 0;
    return ok
      ? green(actual, EVIDENCE)
      : red(
          actual,
          "共享裁决拒绝或逐跳门禁未生效：跨 origin 未放行第二跳必须被拒绝且不继承凭据，/denied 零触达",
          EVIDENCE
        );
  },
};
