import type { Disposer } from "@zeta-agent/framework";
import { isInvokeMessage, safeInput } from "./isolated-protocol";
import { reconciliation } from "./isolated-evaluator-worker-process";
import { makeReport, translateContribution } from "./isolated-evaluator-contributions";
import type { AgentEvent } from "../runtime/agent";
import type { AgentPlugin, PluginContribution } from "./types";
import type { PluginSource } from "./plugin-source";
import type {
  InvocationGate,
  InvokeResult,
  IsolationReport,
  IsolatedPlugin,
  EvalChild,
  ResultMessage,
  InvokeMessage,
  SerializedContribution,
} from "./isolated-evaluator-types";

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
    this.contributions = this.serialized.map((item) =>
      translateContribution(item, (handlerId, event, signal) => this.invoke(handlerId, event, signal))
    );
  }

  get closed(): boolean {
    return this._closed;
  }

  get report(): IsolationReport {
    return makeReport(
      this.trusted,
      this.serialized,
      this.installRegistered,
      this.termination,
      this.reconciliationValue
    );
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
    this.failPending("PLUGIN_EVAL_CLOSED");
    return {
      termination: this.termination,
      ...(this.reconciliationValue === undefined ? {} : { reconciliation: this.reconciliationValue }),
    };
  }

  startReading(): void {
    if (this.reading) return;
    this.reading = true;
    void (async () => {
      try {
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
      } catch (error) {
        this.setTermination("unknown", "output-limit");
        this.child.kill();
        this.failPending(error instanceof Error ? error.message : "PLUGIN_OUTPUT_LIMIT");
        this._closed = true;
        return;
      }
      this._closed = true;
      this.failPending("PLUGIN_EVAL_CLOSED");
    })();
  }

  setTermination(termination: "confirmed" | "unknown", reason?: string): void {
    this.termination = termination;
    if (termination === "unknown") {
      this.reconciliationValue = reconciliation(reason ?? "cancel");
    }
  }

  private failPending(error: string): void {
    for (const done of [...this.pending.values()]) {
      done({ t: "invokeResult", id: "", ok: false, error });
    }
    this.pending.clear();
  }
}

export { IsolatedPluginImpl };
