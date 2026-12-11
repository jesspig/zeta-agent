
import { createHash } from "node:crypto";

const CJS_WRAPPER_PATTERN = /^\s*(?:\/\/[^\n]*\n)*\s*\(function\s*\((?:[^)]*)\)\s*\{/;

export function compatDigest(source: string): string {
  return `sha256:${createHash("sha256").update(source, "utf8").digest("hex")}`;
}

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
