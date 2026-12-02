#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import { assertStartupArtifact, isCompiledExecutable } from "@zeta-agent/deploy";
import { parseArgs, type CliArgs } from "./args";
import { makeRuntime } from "./app-bootstrap";

const VERSION = "0.1.0";
import { runDaemonMode } from "./daemon";
import { runRemoteMode } from "./remote";
import { collectRpcLines, loadModePlugin, readStdinFrames, runHeadless, runTui } from "./cli-modes";
import { EMBEDDED_ASSETS, EMBEDDED_MANIFEST } from "./embedded-assets.generated";
import { resolveDataDir } from "./runtime";

export { createSteerLock, createSteerRunner } from "./steer";
export { createConnectionSequence, makeRuntime, parseModelPrice, selectModelAfterConnect } from "./app-bootstrap";
export { collectRpcLines, loadInteractiveTui, loadModePlugin, promptFromStdin, readStdinFrames } from "./cli-modes";
export type { CliModeSelection } from "./cli-modes";

const HELP = [
  "zeta — 万物皆插件 Agent Harness",
  "",
  "用法:",
  "  zeta                      启动 TUI（默认）",
  "  zeta \"提示词\"              TUI 内直接提交一条提示词",
  "  zeta --headless \"提示词\"   headless 打印模式（无需 TTY）",
  "  zeta --json \"提示词\"       headless JSON 事件流",
  "  zeta --rpc <帧>            headless RPC 帧（探针帧：{\"type\":\"probe\",\"probe\":\"readiness\"}）",
  "  zeta --daemon --token <t>   启动控制面 daemon（HTTP + IPC + 自动重启）",
  "  zeta --remote --endpoint <url> --token <t> <帧>  经远程 SDK 调用控制面",
  "  zeta --watch <目录>        监视插件目录，文件变更不重启生效（可重复）",
  "  zeta --help                显示帮助",
  "  zeta --version             显示版本",
  "",
  "数据目录: ~/.zeta-agent/（当前仅内存态，持久化后续接入）",
  "",
  "模型与连接:",
  "  TUI 内按 /connect 现场输入 API Base URL 与 Key（仅内存，不落盘），",
  "  连接后自动从 {baseUrl}/models 拉取真实模型列表；模型的价格/上下文/多模态",
  "  等元数据来自内置 models.dev 目录（官方实验室去重数据）。无连接则不显示模型。",
  "  环境变量（headless 与 TUI 通用）: ZETA_BASE_URL / ZETA_API_KEY / ZETA_MODEL。",
  "  未配置连接时回退 echo（无网络）。密钥勿写入仓库。",
].join("\n");

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }

  try {
    assertStartupArtifact(EMBEDDED_MANIFEST, EMBEDDED_ASSETS);
  } catch (error) {
    process.stderr.write(`zeta: 启动产物校验失败：${(error as Error).message}\n`);
    return 3;
  }

  if (args.help) {
    process.stdout.write(HELP + "\n");
    return 0;
  }
  if (args.version) {
    process.stdout.write(`zeta ${VERSION}\n`);
    return 0;
  }

  mkdirSync(resolveDataDir(), { recursive: true });

  // 统一流水线：parse（上）→ config → loader → root fiber → mode。
  // 能力诊断只走到 loader 为止，不加载 TUI、不发模型请求。
  const bundle = await makeRuntime(args);
  try {
    if (args.capabilities) {
      const manifest = bundle.runtime.manifest;
      process.stdout.write(
        JSON.stringify({
          profile: manifest.profile,
          plugins: manifest.plugins,
          tools: manifest.tools,
          services: manifest.services,
          session: manifest.session,
          modes: manifest.modes,
          resources: manifest.resources,
          diagnostics: manifest.diagnostics,
          sessionState: {
            id: bundle.runtime.protocol.session.id,
            messageCount: bundle.runtime.protocol.session.messages().length,
            persisted: bundle.sessionStore !== undefined,
          },
        }) + "\n"
      );
      return 0;
    }
    // 单一 loader 在（且只在）这里解析模式；交互式 TTY 守卫早于任何 TUI import。
    const selection = loadModePlugin(args);
    if (args.mode === "tui" && selection === undefined) {
      process.stdout.write("(非 TTY：请用 zeta --headless \"提示词\"；交互式 TUI 需要 TTY)\n");
      return 0;
    }
    if (args.mode === "daemon") return runDaemonMode(args, bundle);
    if (args.mode === "remote") {
      const stdinText = args.prompt === undefined && process.stdin.isTTY === false ? await readStdinFrames() : "";
      return runRemoteMode(
        args,
        collectRpcLines(args.prompt, stdinText, process.stdin.isTTY === true)
      );
    }
    if (selection === undefined) throw new Error(`UNSUPPORTED_MODE: ${args.mode}`);
    return selection.name === "interactive"
      ? await runTui(args, bundle, VERSION)
      : await runHeadless(args, bundle, selection);
  } finally {
    await bundle.runtime.dispose();
    bundle.probes.stop();
  }
}

// Bun compile 的单文件产物里 import.meta.main 为 false，需用可执行文件路径判定。
if (import.meta.main || isCompiledExecutable()) {
  const code = await main();
  process.exit(code);
}
