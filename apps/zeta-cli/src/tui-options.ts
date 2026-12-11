import type { RuntimeTuiOptions, SubmitMode } from "@zeta-agent/tui";
import type { Agent } from "@zeta-agent/agent";
import { createFileSearch } from "./file-search";
import { createShellCommand } from "./shell-command";

type TuiHostOptions = Pick<
  RuntimeTuiOptions,
  | "cwd"
  | "model"
  | "provider"
  | "models"
  | "onModelChange"
  | "onConnect"
  | "connection"
  | "reasoningEffort"
  | "onEffortChange"
  | "onNewSession"
  | "resources"
  | "commandCatalog"
  | "fileSearch"
  | "onShellCommand"
  | "onCommand"
  | "onAbort"
  | "onSubmitError"
  | "telemetry"
  | "debugHud"
>;

export function buildTuiOptions(
  agent: Agent,
  version: string,
  handleCommand: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>,
  host: TuiHostOptions = {},
): RuntimeTuiOptions {
  return {
    title: `zeta v${version}`,
    source: { subscribe: (listener) => agent.subscribe(listener) },
    commands: (text) => handleCommand(text),
    onCommand: host.onCommand,
    onAbort: host.onAbort,
    onSubmitError: host.onSubmitError,
    commandCatalog: host.commandCatalog,
    commandList: [
      { id: "help", title: "显示帮助" },
      { id: "clear", title: "清空当前会话" },
    ],
    mode: "fullscreen",
    onSubmit: (text, mode) => handleCommand(text, mode),
    cwd: host.cwd,
    model: host.model,
    models: host.models,
    onModelChange: host.onModelChange,
    onConnect: host.onConnect,
    connection: host.connection,
    reasoningEffort: host.reasoningEffort,
    onEffortChange: host.onEffortChange,
    onNewSession: host.onNewSession,
    provider: host.provider,
    resources: host.resources,
    fileSearch: host.fileSearch ?? createFileSearch(host.cwd ?? process.cwd()),
    onShellCommand: host.onShellCommand ?? createShellCommand(host.cwd ?? process.cwd()),
    telemetry: host.telemetry,
    debugHud: host.debugHud,
  };
}
