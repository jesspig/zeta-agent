import type { RuntimeTuiOptions, SubmitMode } from "@zeta-agent/tui";
import type { Agent, CompactionEvent } from "@zeta-agent/agent";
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
> & {
  /** 压缩进度事件来源；宿主转发给界面。 */
  readonly compactionEvents?: { subscribe(listener: (event: CompactionEvent) => void): () => void };
};

export function buildTuiOptions(
  agent: Agent,
  version: string,
  handleCommand: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>,
  host: TuiHostOptions = {},
): RuntimeTuiOptions {
  return {
    title: `zeta v${version}`,
    source: {
      subscribe: (listener) => {
        const offAgent = agent.subscribe(listener);
        let current: string | undefined;
        let seq = 0;
        const offCompaction = host.compactionEvents?.subscribe((event) => {
          if (event.type === "compaction_started") {
            seq += 1;
            current = `c${seq}`;
            listener({ type: "compaction", id: current, phase: "running" });
            return;
          }
          if (current === undefined) return;
          if (event.type === "compaction_completed") {
            listener({ type: "compaction", id: current, phase: "done", summary: `tokens ${event.preTokenCount} → ${event.postTokenCount}` });
          } else if (event.type === "compaction_failed") {
            listener({ type: "compaction", id: current, phase: "failed", error: event.reason });
          } else {
            listener({ type: "compaction", id: current, phase: "cancelled" });
          }
          current = undefined;
        });
        return () => {
          offAgent();
          offCompaction?.();
        };
      },
    },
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
