#!/usr/bin/env bun
// 模型目录生成文件缺失时才构建时生成（已存在不重复拉取）；
// 生成失败仅警告并放行安装/门禁入口，权威入口（check/build/typecheck）会硬失败并给出原因。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "packages/agent/src/providers/models-dev.generated.ts");

if (existsSync(target)) {
  console.log("models-dev catalog already present, skipping generation");
} else {
  try {
    execFileSync(process.execPath, [join(root, "packages/agent/scripts/generate-models-dev.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
  } catch (error) {
    console.error(
      `WARN models-dev generation deferred (${error instanceof Error ? error.message : String(error)}); run: bun run generate:models-dev`,
    );
  }
}
