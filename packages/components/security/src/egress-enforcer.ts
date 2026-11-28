/**
 * 平台层出站强制（T-16 / IF-08）：三层（DNS / 平台 / L7）中的平台层生产实例。
 *
 * 机制取自 OpenSandbox egress sidecar 的可移植要点：
 * - Linux nftables：单事务整表重建（`nft -f -` 从 stdin 一次提交即内核事务），
 *   默认链策略 drop（default-deny），allow 集只放行显式规则；
 * - 应用结果三分类：Unchanged（可信未执行）/ Unknown（保守默认：非零退出或
 *   任何 stderr）/ Committed；Unknown 时进入 quiesce——后续 enforce 一律拒绝，
 *   防止旧许可在失败窗口内继续发布（禁止降级放行）；
 * - macOS pf：anchor 单文件 `pfctl -f -` 载入，默认 block；
 * - Windows：WFP 需要原生过滤 API（netsh wfp 无规则添加子命令），如实报告
 *   partial——应用层 DNS gate 与 L7 网关仍 fail-closed，不冒充平台层 active。
 *
 * 诚实边界：平台层报告与文件/凭据边界互相独立——文件隔离（fs.read/fs.write
 * 边界）绝不推断为网络隔离（network.egress 只由本层与 DNS/L7 证据决定）。
 */
import { isEgressAllowed, resolveEgressTarget, type EgressPolicy, type EgressTarget } from "./egress";

/** 三层能力报告：与 T-12 六态 CapabilityState 对齐；各层独立判定。 */
export interface EgressLayerReport {
  readonly layer: "dns" | "platform" | "l7";
  readonly mechanism: string;
  readonly capability: "active" | "partial" | "degraded" | "disabled" | "unsupported" | "pending";
  readonly evidence: string;
  readonly reason: string;
}

/** 平台规则命令（planRules 产出，审查/测试可核查；apply 时经 run seam 执行）。 */
export interface PlatformCommand {
  readonly argv: readonly string[];
  readonly stdin?: string;
  readonly purpose: string;
}

export interface PlatformRunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type PlatformRun = (command: readonly string[], input?: string) => PlatformRunResult;

export interface PlatformEgressEnforcerOptions {
  readonly policy: EgressPolicy;
  /** 命令执行 seam：生产注入 spawnSync 包装；缺省仅生成命令——enforce 时 fail-closed。 */
  readonly run?: PlatformRun;
  readonly platform?: NodeJS.Platform;
  /** readback 验证（可选）：应用后回读内核规则确认，消解「命令失败但可能已提交」歧义。 */
  readonly readback?: () => string | undefined;
}

export interface PlatformEgressEnforcer {
  readonly name: "zeta-egress-platform";
  /** IF-08：逐目标强制。目标未被 allow 覆盖或平台规则未确认应用 → 抛错（fail-closed）。 */
  enforce(target: EgressTarget): void;
  /** 平台层能力报告（独立于文件/凭据边界；不宣称未验证的 active）。 */
  report(): EgressLayerReport;
  /** 平台规则命令序列（不执行；供审查与 dry-run）。 */
  planRules(): readonly PlatformCommand[];
  /** 应用结果三分类（Unchanged/Unknown/Committed）；Unknown 时已进入 quiesce。 */
  lastApply(): "unchanged" | "unknown" | "committed" | "not-applied";
}

const NFT_TABLE = "inet zeta_egress";

/** Linux nftables：单事务整表重建（delete 旧行缺失时剔除该行整体重试一次）。 */
function planNftRules(policy: EgressPolicy): readonly PlatformCommand[] {
  const lines: string[] = [
    `delete table ${NFT_TABLE}`,
    `add table ${NFT_TABLE}`,
    "add set inet zeta_egress allow_v4 { type ipv4_addr; flags interval; }",
    `add chain inet zeta_egress egress { type filter hook output priority 0; policy drop; }`,
    'add rule inet zeta_egress egress oifname "lo" accept',
    "add rule inet zeta_egress egress ct state established,related accept",
    // 加密 DNS 旁路封堵（DoT）：平台层 drop 853，DNS 强制只留应用层 gate。
    "add rule inet zeta_egress egress tcp dport 853 drop",
  ];
  for (const rule of policy.allow) {
    if (isIpv4Literal(rule.host)) {
      lines.push(`add element inet zeta_egress allow_v4 { ${rule.host} }`);
      const port = rule.port === undefined ? "" : ` tcp dport ${rule.port}`;
      lines.push(`add rule inet zeta_egress egress ip daddr @allow_v4${port} accept`.replace("  ", " "));
    }
    // FQDN 规则由应用层 DNS gate 强制（平台层按解析 IP 放行，DNS 解析经 gate 后由调用方喂入）。
  }
  for (const rule of policy.denyAlways) {
    if (isIpv4Literal(rule.host)) {
      const port = rule.port === undefined ? "" : ` tcp dport ${rule.port}`;
      lines.push(`add rule inet zeta_egress egress ip daddr ${rule.host}${port} drop`.replace("  ", " "));
    }
  }
  return [
    {
      argv: ["nft", "-f", "-"],
      stdin: lines.join("\n"),
      purpose: "nftables 单事务整表重建（default-deny + 显式 allow 集 + DoT 封堵）",
    },
  ];
}

/** macOS pf：anchor 单文件载入，默认 block（pfctl -f - 从 stdin 读规则集）。 */
function planPfRules(policy: EgressPolicy): readonly PlatformCommand[] {
  const lines: string[] = [
    "set skip on lo0",
    "block return out all",
    // 加密 DNS 旁路封堵（DoT）：平台层显式 block 853。
    "block return out proto tcp to any port 853",
  ];
  for (const rule of policy.allow) {
    if (isIpv4Literal(rule.host)) {
      const port = rule.port === undefined ? "" : ` port ${rule.port}`;
      lines.push(`pass out inet proto tcp to ${rule.host}${port}`);
    }
  }
  // pf 无 delete-then-add 表语义；-f 覆盖加载即整集替换。
  return [
    { argv: ["pfctl", "-f", "-"], stdin: lines.join("\n"), purpose: "pf anchor 规则集整载（default block + 显式 pass）" },
  ];
}

function isIpv4Literal(host: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
}

export function createPlatformEgressEnforcer(options: PlatformEgressEnforcerOptions): PlatformEgressEnforcer {
  const platform = options.platform ?? process.platform;
  const run = options.run;
  const readback = options.readback;
  let lastApply: "unchanged" | "unknown" | "committed" | "not-applied" = "not-applied";
  let quiesced = false;
  let committedSignature = "";

  const supported = platform === "linux" || platform === "darwin";

  function planRules(): readonly PlatformCommand[] {
    if (platform === "linux") return planNftRules(options.policy);
    if (platform === "darwin") return planPfRules(options.policy);
    return [];
  }

  /** 应用平台规则：三分类 + Unknown 即 quiesce（失败关闭，不降级放行）。 */
  function apply(): void {
    const commands = planRules();
    if (run === undefined || commands.length === 0) {
      // 未装配执行器或不支持的平台：fail-closed，绝不假装已应用。
      lastApply = "unknown";
      quiesced = true;
      throw new Error(
        `EGRESS_ENFORCER_UNAVAILABLE: 平台层执行器未装配（platform=${platform}）；` +
        "应用层 DNS gate 与 L7 网关仍 fail-closed，平台层不得假装 active"
      );
    }
    for (const command of commands) {
      let result = run(command.argv, command.stdin);
      // OpenSandbox missing-table 兜底：首次 delete 旧行失败时剔除该行整体重试一次。
      if (result.status !== 0 && command.stdin?.startsWith(`delete table ${NFT_TABLE}`) === true) {
        const retryStdin = command.stdin.split("\n").filter((line) => !line.startsWith(`delete table ${NFT_TABLE}`)).join("\n");
        result = run(command.argv, retryStdin);
      }
      if (result.status !== 0 || result.stderr.trim().length > 0) {
        // 非零退出或任何 stderr → Unknown：无法证明内核未执行任何操作，保守冻结。
        lastApply = "unknown";
        quiesced = true;
        throw new Error(
          `EGRESS_ENFORCER_FAILED: 平台规则应用未确认（argv=${command.argv.join(" ")} ` +
          `status=${result.status} stderr=${result.stderr.trim().slice(0, 200) || "<empty>"}）；已 quiesce，禁止降级放行`
        );
      }
    }
    // readback 验证（可选）：命令成功但内容与策略不符仍按 Unknown 处理。
    if (readback !== undefined) {
      const snapshot = readback();
      const expected = planRules().map((command) => command.stdin ?? "").join("\n");
      if (snapshot === undefined || !contentMatches(snapshot, expected)) {
        lastApply = "unknown";
        quiesced = true;
        throw new Error("EGRESS_ENFORCER_FAILED: readback 与期望规则集不一致；已 quiesce");
      }
    }
    lastApply = "committed";
    committedSignature = JSON.stringify({ allow: options.policy.allow, deny: options.policy.denyAlways });
  }

  function enforce(target: EgressTarget): void {
    // 策略层先行：无 allow 即拒（与 assertEgressAllowed 同口径，错误码一致）。
    if (!isEgressAllowed(options.policy, target)) throw new Error("EGRESS_DENIED");
    if (quiesced) throw new Error("EGRESS_ENFORCER_QUIESCED: 平台规则上次应用未确认，出站冻结（fail-closed）");
    // 平台规则必须已确认提交；策略在应用后未变更。未应用/平台不支持 → 抛错不降级。
    if (lastApply !== "committed") {
      apply();
      return;
    }
    const signature = JSON.stringify({ allow: options.policy.allow, deny: options.policy.denyAlways });
    if (signature !== committedSignature) apply();
  }

  function report(): EgressLayerReport {
    if (platform === "win32") {
      return {
        layer: "platform",
        mechanism: "Windows Filtering Platform（需原生过滤 API；netsh wfp 无规则添加子命令）",
        capability: "partial",
        evidence: "本机未装配 WFP 原生 addon；应用层 DNS gate（默认拒绝）与 L7 逐跳网关 fail-closed 生效",
        reason: "WFP 原生规则应用在原生 addon 缺失时如实 partial，不冒充平台层 active；平台层缺失不降级为放行",
      };
    }
    if (!supported) {
      return {
        layer: "platform",
        mechanism: `未知平台 ${platform}`,
        capability: "unsupported",
        evidence: "无 nftables/pf 规则生成器",
        reason: "未知平台如实 unsupported",
      };
    }
    if (run === undefined) {
      return {
        layer: "platform",
        mechanism: platform === "linux" ? "nftables 单事务整表重建（default-deny）" : "pf anchor 整载（default block）",
        capability: "pending",
        evidence: `命令序列已可生成（planRules）；执行器 seam 未装配，enforce 时 fail-closed`,
        reason: "生产必须显式注入 run（spawnSync 包装）；缺省不假装已应用",
      };
    }
    if (quiesced) {
      return {
        layer: "platform",
        mechanism: platform === "linux" ? "nftables 单事务整表重建（default-deny）" : "pf anchor 整载（default block）",
        capability: "degraded",
        evidence: `lastApply=${lastApply}；上次应用未确认，已 quiesce 冻结出站`,
        reason: "Unknown 保守处理：失败窗口内禁止旧许可继续发布",
      };
    }
    return {
      layer: "platform",
      mechanism: platform === "linux" ? "nftables 单事务整表重建（default-deny）" : "pf anchor 整载（default block）",
      capability: lastApply === "committed" ? "active" : "pending",
      evidence:
        lastApply === "committed"
          ? `规则已提交（readback=${readback === undefined ? "未启用" : "一致"}）；命令序列经 run seam 真实执行`
          : "命令序列已生成，等待首次 apply",
      reason: "active 仅在规则经执行器真实提交（可选 readback 一致）后声明",
    };
  }

  return {
    name: "zeta-egress-platform",
    enforce,
    report,
    planRules,
    lastApply: () => lastApply,
  };
}

/** readback 宽松比对：内核输出含期望规则的关键行（nft -j list / pfctl -s rules 文本归一）。 */
function contentMatches(snapshot: string, expected: string): boolean {
  const normalize = (text: string): readonly string[] =>
    text.split(/[\n;]/).map((line) => line.trim()).filter((line) => line.length > 0);
  const expectedLines = normalize(expected);
  const snapshotLines = normalize(snapshot);
  return expectedLines.every((line) =>
    snapshotLines.some((snap) => snap.includes(line.replace(/\s+/g, " ")))
  );
}

/** 三层独立能力报告（T-16 步骤 2）：文件边界绝不推断为网络隔离。 */
export function reportEgressLayers(
  dnsGatePresent: boolean,
  platformReport: EgressLayerReport,
  l7GatewayPresent: boolean
): readonly EgressLayerReport[] {
  return [
    {
      layer: "dns",
      mechanism: "应用层 DNS gate：未列 allow 的主机在 resolver 调用前拒绝（DNS 默认拒绝）",
      capability: dnsGatePresent ? "active" : "pending",
      evidence: dnsGatePresent ? "createDnsGate 装配于出站网关；denyAlways 永远优先" : "未装配 DNS gate",
      reason: "DNS 层只按主机名判定，与文件/凭据边界互相独立",
    },
    platformReport,
    {
      layer: "l7",
      mechanism: "L7 逐跳网关：手动重定向跟随，每一跳重新 resolve → policy → enforcers → DNS",
      capability: l7GatewayPresent ? "active" : "pending",
      evidence: l7GatewayPresent ? "createEgressGateway 逐跳 checkHop + 逐跳审计" : "未装配 L7 网关",
      reason: "文件系统隔离（fs 边界）不得推断为网络隔离；L7 证据独立采集",
    },
  ];
}
