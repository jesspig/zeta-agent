/**
 * 隔离求值的 compat 桥接（T-13）。
 *
 * 求值走 evaluatePluginSource（子进程 node:vm 空 realm），源码必须是
 * worker 桥（globalThis.api）能消化的 script。TS/JS 扩展文件经 Bun.build
 * 得到 cjs 产物——一个**未被调用的**包装函数表达式（compat 调用与模块
 * 代码都在函数体内），因此产物一律经 wrapCompatSource 包装：
 *
 * - 前置模块 shim 并以拒绝性 require 调用它：compat 风味的 api.* 调用
 *   随调用执行，注册真实贡献（宿主侧为 IPC 代理）；
 * - module.exports 有自有键时（default-export 数据风味）经
 *   api.provide("default", …) 注册为 service 数据贡献——函数值经 JSON
 *   序列化被丢弃：数据扩展过桥后是纯数据，宿主永不执行其代码。
 */

import { createHash } from "node:crypto";

/** Bun.build cjs 产物形态：可有前导注释行，随后是未被调用的包装函数表达式。 */
const CJS_WRAPPER_PATTERN = /^\s*(?:\/\/[^\n]*\n)*\s*\(function\s*\((?:[^)]*)\)\s*\{/;

export function compatDigest(source: string): string {
  return `sha256:${createHash("sha256").update(source, "utf8").digest("hex")}`;
}

/**
 * 把 Bun.build cjs 产物包装为 compat 求值源码。
 *
 * - 模块 shim：产物引用 module.exports / exports，全部指向同一 shim 对象；
 * - require 提供为拒绝性函数：隔离求值不提供模块解析（fail-closed）；
 * - 调用产物；仅当 module.exports 有自有键时经 api.provide("default", …)
 *   注册数据贡献（compat 风味的空 exports 不产生冗余贡献）。
 * 产物形态与预期不符时抛错（fail-closed），不猜测求值方式。
 */
export function wrapCompatSource(code: string, origin: string): string {
  if (!CJS_WRAPPER_PATTERN.test(code)) {
    throw new Error(`PLUGIN_BUILD_SHAPE_INVALID: unexpected build output for ${origin}`);
  }
  return [
    "// compat bridge shim（T-13）：模块 shim + 拒绝性 require + default 数据贡献",
    "var __zetaModule = { exports: {} };",
    code + "(",
    "  __zetaModule.exports,",
    '  function () { throw new Error("PLUGIN_REQUIRE_DENIED: 隔离求值不提供模块解析"); },',
    "  __zetaModule,",
    JSON.stringify(origin) + ",",
    '  ""',
    ");",
    "if (Object.keys(__zetaModule.exports).length > 0) {",
    '  api.provide("default", __zetaModule.exports);',
    "}",
  ].join("\n");
}
