/**
 * T-12 平台适配器工厂：探测/准备/启动/终止/清理的平台差异收敛为配置，
 * 诚实能力报告由各平台声明；partial 不写成 active。
 */
import {
  SandboxError,
  type CapabilityReport,
  type PreparationTicket,
  type SandboxAdapter,
  type SandboxRequest,
  type TerminationReceipt,
} from "../sandbox-executor";
import {
  buildCapabilityReport,
  candidatePaths,
  checkPathBoundaries,
  detectNativeDependency,
  type AdapterLayerSpec,
} from "./shared";
import { createNodeProcessLauncher } from "../launcher";
import type { LaunchedProcess, ProcessLauncher } from "../types";

export interface PlatformAdapterConfig {
  readonly id: string;
  readonly platform: NodeJS.Platform;
  readonly priority: number;
  /** 原生强制依赖（可选包名或可执行文件），缺失即如实降级。 */
  readonly nativeDependency: string;
  /** 探测命令（如 bwrap --version）；探测失败按依赖缺失处理。 */
  readonly probeCommand: readonly string[];
  /** 生成隔离启动 argv 前缀（如 bwrap 参数、sandbox-exec profile、restricted token 包装）。 */
  readonly buildConfinementArgv: (request: SandboxRequest) => readonly string[];
  /** 原生依赖可用时各效果层的状态声明（不允许出现未兑现的 active）。 */
  readonly layersWithNative: readonly AdapterLayerSpec[];
  /** 原生依赖缺失时各效果层的状态声明（partial/pending/degraded 如实）。 */
  readonly layersWithoutNative: readonly AdapterLayerSpec[];
  /** 平台树终止命令（对已启动 pid）。 */
  readonly treeKillCommand: (pid: number) => readonly string[];
  readonly now?: () => number;
}

export function createPlatformAdapter(config: PlatformAdapterConfig): SandboxAdapter {
  const tickets = new Map<string, { request: SandboxRequest; ticket: PreparationTicket }>();
  const launcher: ProcessLauncher = createNodeProcessLauncher({ platform: config.platform });
  const now = config.now ?? (() => Date.now());

  function probe(_request: SandboxRequest): Promise<CapabilityReport> {
    const probeCommand = config.probeCommand[0];
    if (probeCommand === undefined) throw new SandboxError("ADAPTER_PROBE_FAILED", "probeCommand 不能为空", { adapterId: config.id });
    const native = detectNativeDependency(probeCommand, config.probeCommand.slice(1));
    const layers = native.available ? config.layersWithNative : config.layersWithoutNative;
    const report = buildCapabilityReport(config.id, config.platform, now(), layers);
    return Promise.resolve({
      ...report,
      layers: Object.fromEntries(
        Object.entries(report.layers).map(([effect, layer]) => [
          effect,
          native.available
            ? layer
            : { ...layer, evidence: `${layer.evidence}；原生依赖 ${config.nativeDependency} 缺失（${native.evidence}）` },
        ]),
      ) as CapabilityReport["layers"],
    });
  }

  async function prepare(request: SandboxRequest, report: CapabilityReport): Promise<PreparationTicket> {
    // 文件越界负向校验（fail-closed）：cwd 与绝对路径参数越界即拒绝
    for (const path of candidatePaths(request)) {
      const verdict = checkPathBoundaries(path, {
        workspaceRoots: request.policy.workspaceRoots,
        additionalWritableRoots: request.policy.additionalWritableRoots,
        denyOnly: request.policy.denyOnly,
      });
      if (!verdict.ok) {
        throw new SandboxError("POLICY_DENIED", `文件越界被拒：${verdict.reason}`, {
          requestId: request.id,
          adapterId: config.id,
          path: verdict.path,
        });
      }
    }
    const reportWithConfinement: CapabilityReport = {
      ...report,
      layers: Object.fromEntries(
        Object.entries(report.layers).map(([effect, layer]) => [
          effect,
          effect === "env.scrub" ? { ...layer, state: "active" as const, mechanism: "scrubEnv(prepare 强制)" } : layer,
        ]),
      ) as CapabilityReport["layers"],
    };
    const ticket: PreparationTicket = {
      id: `ticket-${config.id}-${request.id}`,
      adapterId: config.id,
      state: "prepared",
      report: reportWithConfinement,
      scrubbedEnv: request.env ? request.env as Readonly<Record<string, string>> : {},
      credentials: [],
      createdAt: now(),
    };
    tickets.set(ticket.id, { request, ticket });
    return ticket;
  }

  function launch(ticket: PreparationTicket): LaunchedProcess {
    const entry = tickets.get(ticket.id);
    if (entry === undefined) {
      throw new SandboxError("SANDBOX_PREPARATION_FAILED", `票据 ${ticket.id} 未在本适配器登记`, { adapterId: config.id });
    }
    const confinementArgv = config.buildConfinementArgv(entry.request);
    const argv = [...confinementArgv, entry.request.command, ...entry.request.args];
    const launchCommand = argv[0];
    if (launchCommand === undefined) {
      throw new SandboxError("SANDBOX_PREPARATION_FAILED", "confinement argv 为空", { adapterId: config.id });
    }
    return launcher.launch({
      command: launchCommand,
      args: argv.slice(1),
      cwd: entry.request.cwd,
      env: ticket.scrubbedEnv as NodeJS.ProcessEnv,
      detached: entry.request.detached,
      timeoutMs: entry.request.timeoutMs,
      killSignal: entry.request.killSignal,
      stdio: entry.request.stdio,
    });
  }

  async function terminate(process: LaunchedProcess, ticket: PreparationTicket): Promise<TerminationReceipt> {
    const pid = process.pid;
    let treeTerminated = false;
    let evidence = "no pid；句柄已 kill()";
    if (pid !== undefined && Number.isInteger(pid) && pid > 0) {
      try {
        const argv = config.treeKillCommand(pid);
        const killCommand = argv[0];
        if (killCommand === undefined) throw new SandboxError("SANDBOX_UNAVAILABLE", "treeKillCommand 为空", { adapterId: config.id });
        const result = Bun.spawnSync([killCommand, ...argv.slice(1)], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
        treeTerminated = result.exitCode === 0;
        evidence = `${argv.join(" ")} exit=${result.exitCode}`;
      } catch (error) {
        evidence = `树终止失败: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    process.kill();
    return { ticketId: ticket.id, pid, exitCode: await process.exited.catch(() => null), treeTerminated, at: now(), evidence };
  }

  async function cleanup(ticket: PreparationTicket, receipt: TerminationReceipt): Promise<void> {
    tickets.delete(ticket.id);
    if (!receipt.treeTerminated) {
      throw new SandboxError("CLEANUP_UNCONFIRMED", "进程树未确认终止", { ticketId: ticket.id });
    }
  }

  return Object.freeze({
    id: config.id,
    platform: config.platform,
    priority: config.priority,
    nativeDependency: config.nativeDependency,
    probe,
    prepare,
    launch,
    terminate,
    cleanup,
  });
}
