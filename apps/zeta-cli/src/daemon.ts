import type { ApprovalBroker, RuntimeProtocol, SessionStore, WorkspaceStore } from "@zeta-agent/agent";
import {
  createStoreSessionControl,
  createStdoutWriter,
  hostTarget,
  startDaemon,
  type DaemonHandle,
  type DaemonTlsConfig,
  type DeployConfig,
  type RpcRuntime,
  type StdoutWriter,
} from "@zeta-agent/deploy";
import type { CliArgs } from "./args";

interface CliDaemonBundle {
  readonly runtime: { readonly protocol: RuntimeProtocol };
  readonly probes: {
    readiness(): boolean;
    liveness(): boolean;
    configDigest(): string;
  };
  readonly sessionStore?: SessionStore;
  readonly workspaceStore?: WorkspaceStore;
  readonly approval?: ApprovalBroker;
}

export function createCliRpcRuntime(bundle: CliDaemonBundle): RpcRuntime {
  const store = bundle.sessionStore ?? (bundle.runtime as { sessionStore?: SessionStore }).sessionStore;
  if (store === undefined) throw new Error("SESSION_STORE_REQUIRED");
  return {
    protocol: bundle.runtime.protocol,
    approval: bundle.approval ?? (bundle.runtime as { approval?: ApprovalBroker }).approval,
    probes: bundle.probes,
    session: createStoreSessionControl({
      store,
      workspaceStore: bundle.workspaceStore ?? (bundle.runtime as { workspaceStore?: WorkspaceStore }).workspaceStore,
    }),
  };
}

interface CliDaemonOptions {
  readonly port?: number;
  readonly ipcPort?: number;
  readonly token?: string;
  readonly writer?: StdoutWriter;
  readonly runtimeFactory?: () => RpcRuntime;
  readonly autoRestart?: boolean;
  readonly leaseTtlMs?: number;
  readonly heartbeatMs?: number;
  readonly tls?: DaemonTlsConfig;
  readonly allowPlainLoopback?: boolean;
}

export function startCliDaemon(
  args: CliArgs,
  bundle: CliDaemonBundle,
  options: CliDaemonOptions = {}
): DaemonHandle {
  const token = options.token ?? args.token ?? process.env.ZETA_DAEMON_TOKEN;
  if (typeof token !== "string" || token.length === 0) throw new Error("DAEMON_TOKEN_REQUIRED");
  const config: DeployConfig = { target: hostTarget() ?? "linux-x64" };
  return startDaemon({
    token,
    config,
    runtime: createCliRpcRuntime(bundle),
    runtimeFactory: options.runtimeFactory ?? (() => createCliRpcRuntime(bundle)),
    autoRestart: options.autoRestart ?? true,
    leaseTtlMs: options.leaseTtlMs,
    heartbeatMs: options.heartbeatMs,
    tls: options.tls,
    allowPlainLoopback: options.allowPlainLoopback ?? true,
    port: options.port ?? 0,
    ipcPort: options.ipcPort ?? 0,
    writer: options.writer,
  });
}

export async function runDaemonMode(args: CliArgs, bundle: CliDaemonBundle): Promise<number> {
  const writer = createStdoutWriter({
    write: (chunk) => process.stdout.write(chunk) !== false,
    diagnostic: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
  const handle = startCliDaemon(args, bundle, { writer });
  writer.diagnostic(`daemon http ${handle.url} ipc ${handle.ipcPort} generation ${handle.generation}`);
  await new Promise<void>((resolve) => {
    const stop = (): void => resolve();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  await handle.stop();
  await writer.close();
  return 0;
}
