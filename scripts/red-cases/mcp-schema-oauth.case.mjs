import { anchor } from "./common.mjs";

/** RED-14：原始 18 条之一；测试工具/协议插件轨删除后无公开入口，按 needs-fixture 如实记录。 */
export default {
  id: "RED-14-mcp-schema-oauth",
  expected: "green",
  title: "工具 schema 生产请求保真 + OAuth discovery/PKCE/callback 显式闭环",
  expectation: `${anchor("packages/agent/src/plugins/mcp/oauth-grant.ts", "discoverMcpOAuthMetadata")} 声明的 input/output schema 必须原样进入生产请求；OAuth 必须真实 discovery/PKCE/state/callback 闭环，明文 origin 显式拒绝`,
  needsFixture: "对应插件与授权模块已从生产代码删除，当前工作树没有可 import 的 schema/OAuth 入口；强行探测只会得到 BROKEN。原始期望与失败原因见 scripts/red-cases/RED-LOG.md 与 needs-fixture.md；恢复该能力后再补可执行 probe。",
  evidence: "scripts/red-cases/needs-fixture.md",
};
