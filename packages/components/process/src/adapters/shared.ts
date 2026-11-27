/**
 * T-12 三平台隔离适配器共享件：路径边界校验与能力报告构造。
 * 诚实口径：partial 不写成 active；native 依赖缺失时如实降级并声明机制。
 */
import {
  EFFECT_IDS,
  type CapabilityReport,
  type EffectId,
  type LayerReport,
  type Platform,
  type SandboxRequest,
} from "../sandbox-executor";

export interface PathBoundaries {
  readonly workspaceRoots: readonly string[];
  readonly additionalWritableRoots?: readonly string[];
  readonly denyOnly: readonly string[];
}

function normalize(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 路径是否位于 root 之内（前缀边界；分隔符对齐防前缀穿越）。 */
export function isInsideRoot(path: string, root: string): boolean {
  const p = normalize(path);
  const r = normalize(root);
  return p === r || p.startsWith(`${r}/`);
}

export interface PathVerdict {
  readonly ok: boolean;
  readonly path: string;
  readonly reason: string;
}

/**
 * 文件越界负向校验：候选路径必须落在 workspaceRoots（或附加可写根）内，
 * 且不得命中 denyOnly。任一越界即拒绝（fail-closed）。
 */
export function checkPathBoundaries(path: string, boundaries: PathBoundaries): PathVerdict {
  const normalized = normalize(path);
  for (const deny of boundaries.denyOnly) {
    if (normalized === normalize(deny) || normalized.startsWith(`${normalize(deny)}/`)) {
      return { ok: false, path, reason: `命中 denyOnly: ${deny}` };
    }
  }
  const roots = [...boundaries.workspaceRoots, ...(boundaries.additionalWritableRoots ?? [])];
  if (roots.length > 0 && !roots.some((root) => isInsideRoot(path, root))) {
    return { ok: false, path, reason: `越界：不在 workspaceRoots 内（${roots.join(", ")}）` };
  }
  return { ok: true, path, reason: "在边界内" };
}

/** 从请求中提取需要校验的候选路径（cwd 与 args 中形似路径的参数）。 */
export function candidatePaths(request: SandboxRequest): string[] {
  const paths = [request.cwd ?? ""].filter((p) => p.length > 0);
  for (const arg of request.args) {
    // 形似绝对路径或显式相对路径的参数才参与边界校验，避免误伤普通参数
    if (/^([a-zA-Z]:[\\/]|\/|~\/)/.test(arg)) paths.push(arg);
  }
  return paths;
}

export interface AdapterLayerSpec {
  readonly effect: EffectId;
  readonly state: LayerReport["state"];
  readonly mechanism: string;
  readonly evidence: string;
  readonly reason: string;
  readonly nativeDependency?: string;
}

export function buildCapabilityReport(
  adapterId: string,
  platform: Platform,
  probedAt: number,
  layers: readonly AdapterLayerSpec[],
): CapabilityReport {
  const map = {} as Record<EffectId, LayerReport>;
  for (const effect of EFFECT_IDS) {
    const spec = layers.find((layer) => layer.effect === effect);
    map[effect] = spec
      ? { effect, state: spec.state, mechanism: spec.mechanism, evidence: spec.evidence, reason: spec.reason, platformBound: true }
      : { effect, state: "unsupported", mechanism: "未声明", evidence: "适配器未探测该效果", reason: "未声明的效果一律 unsupported", platformBound: true };
  }
  const states = new Set(Object.values(map).map((layer) => layer.state));
  const requiredLike = [...states];
  let overall: CapabilityReport["overall"];
  if (requiredLike.every((state) => state === "active")) overall = "active";
  else if (requiredLike.some((state) => state === "unsupported" || state === "disabled")) overall = "unsupported";
  else if (requiredLike.some((state) => state === "pending" || state === "degraded")) overall = "degraded";
  else overall = "partial";
  return { adapterId, platform, probedAt, layers: map, overall };
}

/** 探测原生依赖是否可用：不存在或探测失败都按缺失处理（诚实降级）。 */
export function detectNativeDependency(command: string, args: readonly string[]): { available: boolean; evidence: string } {
  try {
    const result = Bun.spawnSync([command, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const ok = result.exitCode === 0;
    return { available: ok, evidence: ok ? `${command} 探测成功` : `${command} exit=${result.exitCode}` };
  } catch (error) {
    return { available: false, evidence: `${command} 不可用: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** 六态对照口径：允许的状态集合（防止把 partial 写成 active 的笔误）。 */
export const CAPABILITY_STATES: readonly LayerReport["state"][] = ["active", "partial", "degraded", "disabled", "unsupported", "pending"];
