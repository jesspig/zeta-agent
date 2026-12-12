/**
 * 信息视图内容：/status 与 /debug 的行数据，全部来自运行时真实状态。
 */
import type { InfoLine } from "./components/info-dialog";

interface InfoViewDeps {
  readonly view: "status" | "debug" | "usage";
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
  readonly cwd?: string | undefined;
  readonly connectionUrl?: string | undefined;
  readonly status: string;
  readonly route: string;
  readonly tabCount: number;
  readonly width: number;
  readonly height: number;
  readonly hasSource: boolean;
  readonly layers: number;
  readonly commands: number;
  readonly mode: string;
  readonly leader: string;
  readonly telemetry?: import("./telemetry-types").AgentUsageTelemetry | undefined;
}

export function buildInfoLines(deps: InfoViewDeps): readonly InfoLine[] {
  const base: InfoLine[] = [
    { label: "模型：", value: deps.model ?? "未设置" },
    { label: "提供方：", value: deps.provider ?? "未设置" },
    { label: "工作目录：", value: deps.cwd ?? "未设置" },
    { label: "连接：", value: deps.connectionUrl ?? "未连接" },
    { label: "运行状态：", value: deps.status },
    { label: "路由：", value: deps.route },
    { label: "打开标签：", value: String(deps.tabCount) },
  ];
  if (deps.view === "status") return base;
  if (deps.view === "usage") {
    const used = deps.telemetry?.usedTokens;
    const limit = deps.telemetry?.contextLimit;
    const usage: InfoLine[] = [
      { label: "已用 tokens：", value: used === undefined ? "未提供" : String(used) },
      { label: "上下文上限：", value: limit === undefined ? "未提供" : String(limit) },
    ];
    if (used !== undefined && limit !== undefined && limit > 0) {
      usage.push({ label: "上下文占用：", value: `${Math.round((used / limit) * 100)}%` });
    }
    const pricing = deps.telemetry?.pricing;
    if (pricing === undefined) {
      usage.push({ label: "定价：", value: "未提供" });
    } else {
      usage.push({ label: "输入价：", value: `${pricing.inputPerMillion}/M` });
      usage.push({ label: "输出价：", value: `${pricing.outputPerMillion}/M` });
      if (pricing.cacheReadPerMillion !== undefined) usage.push({ label: "缓存读价：", value: `${pricing.cacheReadPerMillion}/M` });
      if (pricing.cacheWritePerMillion !== undefined) usage.push({ label: "缓存写价：", value: `${pricing.cacheWritePerMillion}/M` });
    }
    usage.push({ label: "额度：", value: "宿主未提供" });
    return [...base, ...usage];
  }
  return [
    ...base,
    { label: "终端尺寸：", value: `${deps.width}×${deps.height}` },
    { label: "事件源：", value: deps.hasSource ? "已接入" : "未接入" },
    { label: "键位层：", value: String(deps.layers) },
    { label: "已注册命令：", value: String(deps.commands) },
    { label: "当前模式：", value: deps.mode },
    { label: "leader：", value: deps.leader },
  ];
}