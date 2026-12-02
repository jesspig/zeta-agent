import type { Disposer } from "@zeta-agent/framework";
import { pluginSystemSandbox } from "./sandbox-support";
import { isInvokeMessage, safeInput } from "./isolated-protocol";
import { reconciliation } from "./isolated-evaluator-child";
import type { AgentEvent } from "../runtime/agent";
import type { AgentPlugin, PluginContribution } from "./types";
import type { PluginSource } from "./plugin-source";
import type {
  SerializedContribution,
  SerializedMeta,
  InvocationGate,
  InvokeResult,
  IsolationReport,
  IsolatedPlugin,
  CapabilityRecord,
  EvalChild,
  ResultMessage,
  InvokeMessage,
} from "./isolated-evaluator-types";

function metaOf(item: SerializedMeta) {
  return {
    ...(item.order === undefined ? {} : { order: item.order }),
    ...(item.priority === undefined ? {} : { priority: item.priority }),
    ...(item.dependsOn === undefined ? {} : { dependsOn: item.dependsOn }),
    ...(item.replaceable === undefined ? {} : { replaceable: item.replaceable }),
    ...(item.required === undefined ? {} : { required: item.required }),
    ...(item.source === undefined ? {} : { source: item.source }),
    ...(item.digest === undefined ? {} : { digest: item.digest }),
  };
}

function makeReport(
  trusted: boolean,
  contributions: readonly SerializedContribution[],
  installRegistered: boolean,
  termination: "confirmed" | "unknown",
  reconciliationValue?: string
): IsolationReport {
  const capabilities: CapabilityRecord[] = [];
  for (const item of contributions) {
    const executable = item.kind !== "section" && item.kind !== "service";
    const allowed = trusted && executable;
    const descriptorHandlerId = item.kind === "tool" ? item.tool.handlerId : "handlerId" in item ? item.handlerId : undefined;
    capabilities.push({
      kind: item.kind,
      ...("name" in item ? { name: item.name } : {}),
      ...("event" in item ? { event: item.event } : {}),
      ...(descriptorHandlerId === undefined ? {} : { handlerId: descriptorHandlerId }),
      executionPath: allowed ? "child-vm-ipc" : "host-data",
      executableInHost: allowed,
      reason: allowed
        ? "TRUSTED_IPC_PROXY"
        : executable
          ? "UNTRUSTED_HOST_EXECUTION_BLOCKED"
          : "DATA_ONLY_CONTRIBUTION",
    });
  }
  if (installRegistered) {
    capabilities.push({
      kind: "install",
      executionPath: trusted ? "child-vm-ipc" : "host-data",
      executableInHost: trusted,
      reason: trusted ? "TRUSTED_IPC_PROXY" : "UNTRUSTED_HOST_EXECUTION_BLOCKED",
    });
  }
  return {
    topLevelExecution: "child-vm",
    digestVerified: true,
    termination,
    ...(reconciliationValue === undefined ? {} : { reconciliation: reconciliationValue }),
    capabilities,
    systemSandbox: pluginSystemSandbox(),
  };
}

class IsolatedPluginImpl implements IsolatedPlugin {
  readonly kind = "AgentPlugin" as const;
  readonly isolated = true as const;
  readonly name: string;
  readonly contributions: readonly PluginContribution[];
  readonly digest: string;
  readonly trusted: boolean;
  readonly source: string | undefined;
  readonly capabilities: readonly string[] | undefined;
  readonly version: string | undefined;
  readonly installRegistered: boolean;

  private readonly serialized: readonly SerializedContribution[];
  private readonly child: EvalChild;
  private readonly lines: AsyncGenerator<string>;
  private gate: InvocationGate | undefined;
  private readonly invokeTimeoutMs: number;
  private readonly terminateGraceMs: number;
  private readonly pending = new Map<string, (message: InvokeMessage) => void>();
  private _closed = false;
  private sequence = 0;
  private reading = false;
  private termination: "confirmed" | "unknown" = "confirmed";
  private reconciliationValue: string | undefined;
  installPromise: Promise<InvokeResult> | undefined;

  constructor(options: {
    readonly source: PluginSource;
    readonly result: ResultMessage;
    readonly child: EvalChild;
    readonly lines: AsyncGenerator<string>;
    readonly gate: InvocationGate | undefined;
    readonly invokeTimeoutMs: number;
    readonly terminateGraceMs: number;
  }) {
    this.name = options.result.name ?? options.source.name;
    this.digest = options.source.digest;
    this.trusted = options.source.trusted;
    this.source = options.source.origin;
    this.capabilities = options.source.capabilities;
    this.version = options.source.version;
    this.installRegistered = options.result.installRegistered === true;
    this.child = options.child;
    this.lines = options.lines;
    this.gate = options.gate;
    this.invokeTimeoutMs = options.invokeTimeoutMs;
    this.terminateGraceMs = options.terminateGraceMs;
    this.serialized = options.result.contributions ?? [];
    this.contributions = this.serialized.map((item) => this.translate(item));
  }

  get closed(): boolean {
    return this._closed;
  }

  /** 报告随终止状态动态更新，始终与实际执行路径一致。 */
  get report(): IsolationReport {
    return makeReport(
      this.trusted,
      this.serialized,
      this.installRegistered,
      this.termination,
      this.reconciliationValue
    );
  }

  private translate(item: SerializedContribution): PluginContribution {
    const meta = metaOf(item);
    switch (item.kind) {
      case "section":
        return { kind: "section", text: item.text, ...meta } as PluginContribution;
      case "service":
        return {
          kind: "service",
          name: item.name,
          ...(item.value === undefined ? {} : { value: item.value }),
          ...meta,
        } as PluginContribution;
      case "tool":
        return {
          kind: "tool",
          ...meta,
          tool: {
            name: item.tool.name,
            ...(item.tool.description === undefined ? {} : { description: item.tool.description }),
            parameters: item.tool.parameters,
            execute: (input: unknown, signal?: AbortSignal) =>
              this.invoke(item.tool.handlerId, input, signal).then((result) => {
                if (!result.ok) throw new Error(result.error ?? "PLUGIN_TOOL_INVOKE_FAILED");
                return result.value;
              }),
          },
        } as PluginContribution;
      case "hook":
        return {
          kind: "hook",
          event: item.event,
          ...meta,
          // hook 链要求同步 handler；IPC 结果只做失败日志，不回灌宿主返回值。
          handler: (event: AgentEvent) => {
            void this.invoke(item.handlerId, safeInput(event)).catch(() => undefined);
          },
        } as PluginContribution;
      case "wrap":
        return {
          kind: "wrap",
          name: item.name,
          ...meta,
          handler: (event: AgentEvent, signal?: AbortSignal) =>
            this.invoke(item.handlerId, safeInput(event), signal).then(() => undefined),
        } as PluginContribution;
      case "task":
        return {
          kind: "task",
          name: item.name,
          ...meta,
          handler: () => this.invoke(item.handlerId, undefined).then(() => undefined),
        } as PluginContribution;
    }
  }

  setInvocationGate(gate: InvocationGate | undefined): void {
    this.gate = gate;
  }

  install(): Disposer {
    if (this.installRegistered && this.trusted) {
      this.installPromise = this.invoke("install", undefined);
    }
    return () => {
      void this.terminate();
    };
  }

  async invoke(handlerId: string, event?: unknown, signal?: AbortSignal): Promise<InvokeResult> {
    if (this._closed) {
      return { ok: false, error: "PLUGIN_EVAL_CLOSED", ...(this.reconciliationValue ? { reconciliation: this.reconciliationValue } : {}) };
    }
    if (this.gate !== undefined) {
      try {
        await this.gate.check({
          plugin: this.name,
          handlerId,
          event,
          trusted: this.trusted,
          kind: handlerId.split(":")[0] ?? "unknown",
        });
      } catch (error) {
        return { ok: false, error: String(error instanceof Error ? error.message : error) };
      }
    }
    const id = `invoke:${(this.sequence += 1)}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    try {
      const response = new Promise<InvokeMessage>((done) => this.pending.set(id, done));
      this.child.stdin.write(
        `${JSON.stringify({ t: "invoke", id, handlerId, event: safeInput(event) })}\n`
      );
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("PLUGIN_INVOKE_TIMEOUT")), this.invokeTimeoutMs);
      });
      const aborted = new Promise<never>((_resolve, reject) => {
        if (signal?.aborted === true) reject(new Error("PLUGIN_INVOKE_ABORTED"));
        else if (signal !== undefined) {
          abortListener = () => reject(new Error("PLUGIN_INVOKE_ABORTED"));
          signal.addEventListener("abort", abortListener, { once: true });
        }
      });
      const message = await Promise.race([response, timeout, aborted]);
      return {
        ok: message.ok,
        ...(message.value === undefined ? {} : { value: safeInput(message.value) }),
        ...(message.error === undefined ? {} : { error: message.error }),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const state = await this.terminate();
      // 超时/取消无法确认 handler 是否已完成副作用：按 T-12 记 unknown，禁止普通重试。
      if (reason === "PLUGIN_INVOKE_TIMEOUT" || reason === "PLUGIN_INVOKE_ABORTED") {
        this.setTermination("unknown", reason === "PLUGIN_INVOKE_ABORTED" ? "cancel" : "timeout");
      }
      const reconciliationValue = this.report.reconciliation ?? state.reconciliation;
      return {
        ok: false,
        error: reason,
        ...(reconciliationValue === undefined ? {} : { reconciliation: reconciliationValue }),
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (abortListener !== undefined && signal !== undefined) {
        signal.removeEventListener("abort", abortListener);
      }
      this.pending.delete(id);
    }
  }

  async terminate(): Promise<{ termination: "confirmed" | "unknown"; reconciliation?: string }> {
    if (this._closed) {
      return {
        termination: this.termination,
        ...(this.reconciliationValue === undefined ? {} : { reconciliation: this.reconciliationValue }),
      };
    }
    this._closed = true;
    try {
      this.child.stdin.write(`${JSON.stringify({ t: "stop" })}\n`);
      this.child.stdin.end();
    } catch {
      // 管道已关闭：继续按退出状态对账。
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"unknown">((done) => {
      timer = setTimeout(() => done("unknown"), this.terminateGraceMs);
    });
    const exited: Promise<"confirmed" | "unknown"> = this.child.exited.then(
      () => "confirmed" as const,
      () => "unknown" as const
    );
    const outcome = await Promise.race<"confirmed" | "unknown">([exited, timeout]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === "unknown") {
      this.child.kill();
      this.termination = "unknown";
      this.reconciliationValue = reconciliation("cancel");
    }
    for (const done of [...this.pending.values()]) {
      done({ t: "invokeResult", id: "", ok: false, error: "PLUGIN_EVAL_CLOSED" });
    }
    this.pending.clear();
    return {
      termination: this.termination,
      ...(this.reconciliationValue === undefined ? {} : { reconciliation: this.reconciliationValue }),
    };
  }

  /** 启动后台行读取；由 evaluatePluginSource 在构造后调用。 */
  startReading(): void {
    if (this.reading) return;
    this.reading = true;
    void (async () => {
      for await (const line of this.lines) {
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (isInvokeMessage(message)) {
          const done = this.pending.get(message.id);
          if (done !== undefined) {
            this.pending.delete(message.id);
            done(message);
            continue;
          }
        }
      }
      this._closed = true;
      for (const done of [...this.pending.values()]) {
        done({ t: "invokeResult", id: "", ok: false, error: "PLUGIN_EVAL_CLOSED" });
      }
      this.pending.clear();
    })();
  }

  setTermination(termination: "confirmed" | "unknown", reason?: string): void {
    this.termination = termination;
    if (termination === "unknown") {
      this.reconciliationValue = reconciliation(reason ?? "cancel");
    }
  }

}

export { IsolatedPluginImpl };
