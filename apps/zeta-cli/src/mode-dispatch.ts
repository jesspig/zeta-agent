import type { CliArgs } from "./args";
import type { AgentBundle } from "./app-bootstrap";
import { collectRpcLines, loadModePlugin, readStdinFrames, runHeadless, runTui } from "./cli-modes";
import { runDaemonMode } from "./daemon";
import { runRemoteMode } from "./remote";

export function printCapabilities(bundle: AgentBundle): void {
  const manifest = bundle.runtime.manifest;
  process.stdout.write(JSON.stringify({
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
  }) + "\n");
}

export async function dispatchMode(args: CliArgs, bundle: AgentBundle, version: string): Promise<number> {
  if (args.capabilities) {
    printCapabilities(bundle);
    return 0;
  }
  const selection = loadModePlugin(args);
  if (args.mode === "tui" && selection === undefined) {
    process.stdout.write("(非 TTY：请用 zeta --headless \"提示词\"；交互式 TUI 需要 TTY)\n");
    return 0;
  }
  if (args.mode === "daemon") return runDaemonMode(args, bundle);
  if (args.mode === "remote") {
    const stdinText = args.prompt === undefined && process.stdin.isTTY === false ? await readStdinFrames() : "";
    return runRemoteMode(args, collectRpcLines(args.prompt, stdinText, process.stdin.isTTY === true));
  }
  if (selection === undefined) throw new Error(`UNSUPPORTED_MODE: ${args.mode}`);
  return selection.name === "interactive"
    ? await runTui(args, bundle, version)
    : await runHeadless(args, bundle, selection);
}
