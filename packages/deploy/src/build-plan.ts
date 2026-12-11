import { assertTarget, targetArch, TARGETS, type TargetId } from "./targets";

export interface LocalBuildPlan {
  readonly target: TargetId;
  readonly bunTarget: string;
  readonly binaryName: string;
  readonly os: "linux" | "darwin" | "win32";
  readonly arch: "x64" | "arm64";
  readonly libc: "glibc" | "musl";
  readonly baseline: boolean;
  readonly assets: readonly string[];
}

const BUN_OS: Readonly<Record<string, string>> = Object.freeze({
  linux: "linux",
  darwin: "darwin",
  win32: "windows",
});

function createPlan(target: TargetId): LocalBuildPlan {
  const os = target.split("-")[0] as LocalBuildPlan["os"];
  const arch = targetArch(target);
  const libc = target.includes("musl") ? "musl" : "glibc";
  const baseline = target.includes("baseline");
  const bunOs = BUN_OS[os];
  if (bunOs === undefined) throw new Error(`INVALID_TARGET: ${target}`);
  return Object.freeze({
    target,
    bunTarget: `bun-${bunOs}-${arch}${libc === "musl" ? "-musl" : ""}${baseline ? "-baseline" : ""}`,
    binaryName: `zeta-${target}${os === "win32" ? ".exe" : ""}`,
    os,
    arch,
    libc,
    baseline,
    assets: Object.freeze([
      "arch-marker.zetaasset",
      "resource-catalog.zetaasset",
      "prompts/system.md",
      "skills/builtins/SKILL.md",
      "schema/config.zetaasset",
    ]),
  });
}

export const LOCAL_BUILD_PLANS: readonly LocalBuildPlan[] = Object.freeze(TARGETS.map(createPlan));

const PLANS_BY_TARGET = new Map<string, LocalBuildPlan>(LOCAL_BUILD_PLANS.map((plan) => [plan.target, plan]));

export function buildPlanFor(target: string): LocalBuildPlan {
  assertTarget(target);
  return PLANS_BY_TARGET.get(target)!;
}

export function hostTarget(platform = process.platform, arch = process.arch): string | undefined {
  if (arch !== "x64" && arch !== "arm64") return undefined;
  const candidate = `${platform}-${arch}`;
  return PLANS_BY_TARGET.has(candidate) ? candidate : undefined;
}
